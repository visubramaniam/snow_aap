#!/usr/bin/env python3
"""
Back up and restore Ansible Automation Platform (AAP) workflow and job templates.

  export   Pulls a workflow job template, every template its nodes run (job templates,
           nested workflows, approval steps), their surveys, labels and credential
           *names* into JSON files under ./export/. Use --all for every workflow and
           job template the user can read.
  restore  Recreates or updates those templates in an AAP (the same one or another),
           matching everything by name: inventory, project, execution environment,
           organization and credentials must already exist there.
           Existing workflow nodes are replaced. A backup of each template it is about
           to overwrite is written first to ./backup_before_restore_<timestamp>/.

No secrets are exported: credentials are referenced by name only, and AAP never
returns credential or password-survey values ("$encrypted$"). The export still
warns about extra_vars keys that look like secrets, so review files before you commit.

Only the Python 3 standard library is needed.

Examples
  export AAP=https://aap.example.com AAP_USER=admin        # password is prompted
  ./aap_templates.py export                                 # the default workflow + what it runs
  ./aap_templates.py export --workflow "My other workflow"
  ./aap_templates.py export --all
  ./aap_templates.py restore --dry-run                      # show what would change
  ./aap_templates.py restore                                # restore everything in ./export
  ./aap_templates.py restore --only "Create LDEV, Map to ESXi Server and create Datastore"

Environment
  AAP             AAP URL, e.g. https://aap.example.com (required)
  AAP_USER        user for basic auth (default admin); password from AAP_PASSWORD or a prompt
  AAP_TOKEN       OAuth/personal token instead of user and password
  AAP_API_PREFIX  /api/controller/v2 for AAP 2.5+ (default), /api/v2 for AAP 2.4 and older
  AAP_CA_BUNDLE   PEM file of your internal CA (preferred for a lab AAP with an internal CA)
  AAP_INSECURE=1  skip TLS verification instead; same as -k. Use only on a trusted lab network.
"""
import argparse
import base64
import datetime
import getpass
import json
import os
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_WORKFLOW = 'Create LDEV, Map to ESXi Server and create Datastore'
HERE = os.path.dirname(os.path.abspath(__file__))
FORMAT_VERSION = 1

# Foreign keys exported as names and looked up by name on restore: field -> API collection
JT_FKS = {
    'organization': 'organizations',
    'inventory': 'inventories',
    'project': 'projects',
    'execution_environment': 'execution_environments',
    'webhook_credential': 'credentials',
}
WJT_FKS = {
    'organization': 'organizations',
    'inventory': 'inventories',
    'webhook_credential': 'credentials',
}
NODE_FKS = {
    'inventory': 'inventories',
    'execution_environment': 'execution_environments',
}
# Writable fields kept in the export (anything else AAP returns is read-only or an FK above)
JT_FIELDS = [
    'name', 'description', 'job_type', 'playbook', 'scm_branch', 'forks', 'limit', 'verbosity',
    'extra_vars', 'job_tags', 'force_handlers', 'skip_tags', 'start_at_task', 'timeout',
    'use_fact_cache', 'host_config_key', 'ask_scm_branch_on_launch', 'ask_diff_mode_on_launch',
    'ask_variables_on_launch', 'ask_limit_on_launch', 'ask_tags_on_launch',
    'ask_skip_tags_on_launch', 'ask_job_type_on_launch', 'ask_verbosity_on_launch',
    'ask_inventory_on_launch', 'ask_credential_on_launch', 'ask_execution_environment_on_launch',
    'ask_labels_on_launch', 'ask_forks_on_launch', 'ask_job_slice_count_on_launch',
    'ask_timeout_on_launch', 'ask_instance_groups_on_launch', 'survey_enabled', 'become_enabled',
    'diff_mode', 'allow_simultaneous', 'job_slice_count', 'webhook_service',
    'prevent_instance_group_fallback',
]
WJT_FIELDS = [
    'name', 'description', 'extra_vars', 'survey_enabled', 'allow_simultaneous',
    'ask_variables_on_launch', 'limit', 'scm_branch', 'ask_inventory_on_launch',
    'ask_scm_branch_on_launch', 'ask_limit_on_launch', 'ask_labels_on_launch',
    'ask_skip_tags_on_launch', 'ask_tags_on_launch', 'skip_tags', 'job_tags', 'webhook_service',
]
NODE_FIELDS = [
    'identifier', 'extra_data', 'all_parents_must_converge', 'scm_branch', 'job_type',
    'job_tags', 'skip_tags', 'limit', 'diff_mode', 'verbosity', 'forks', 'job_slice_count',
    'timeout',
]
SECRET_KEY = re.compile(r'pass(word)?|secret|token|api_?key|private_?key', re.I)


def log(msg):
    print(msg, file=sys.stderr)


def slug(name):
    return re.sub(r'[^A-Za-z0-9._-]+', '_', name).strip('_') or 'unnamed'


class AAP:
    def __init__(self, url, prefix, user=None, password=None, token=None, insecure=False, dry_run=False):
        self.base = url.rstrip('/')
        self.prefix = '/' + prefix.strip('/') + '/'
        self.dry_run = dry_run
        if insecure:
            self.ctx = ssl._create_unverified_context()
        else:
            self.ctx = ssl.create_default_context(cafile=os.environ.get('AAP_CA_BUNDLE') or None)
        if token:
            self.auth = 'Bearer ' + token
        else:
            self.auth = 'Basic ' + base64.b64encode(('%s:%s' % (user, password)).encode()).decode()
        self._cache = {}

    def url(self, path):
        if path.startswith('http'):
            return path
        if path.startswith('/api/'):
            return self.base + path
        return self.base + self.prefix + path.lstrip('/')

    def request(self, method, path, body=None, write=False):
        if write and self.dry_run:
            log('  [dry-run] %s %s %s' % (method, path, json.dumps(body)[:200] if body is not None else ''))
            return {'id': -1}
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url(path), data=data, method=method)
        req.add_header('Authorization', self.auth)
        req.add_header('Accept', 'application/json')
        if data is not None:
            req.add_header('Content-Type', 'application/json')
        try:
            with urllib.request.urlopen(req, context=self.ctx, timeout=60) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors='replace')[:800]
            raise SystemExit('AAP %s %s -> HTTP %s: %s' % (method, path, e.code, detail))
        except urllib.error.URLError as e:
            raise SystemExit('Cannot reach %s: %s (for an internal CA set AAP_CA_BUNDLE, or use -k)' % (self.url(path), e.reason))

    def get(self, path):
        return self.request('GET', path)

    def post(self, path, body):
        return self.request('POST', path, body, write=True)

    def patch(self, path, body):
        return self.request('PATCH', path, body, write=True)

    def delete(self, path):
        return self.request('DELETE', path, write=True)

    def list(self, path, **params):
        params.setdefault('page_size', 200)
        sep = '&' if '?' in path else '?'
        nxt = path + sep + urllib.parse.urlencode(params)
        out = []
        while nxt:
            page = self.get(nxt)
            out.extend(page.get('results', []))
            nxt = page.get('next')
        return out

    def find(self, collection, name, **extra):
        """Object in a collection by exact name (cached); None if missing."""
        key = (collection, name, tuple(sorted(extra.items())))
        if key not in self._cache:
            hits = self.list(collection + '/', name=name, **extra)
            self._cache[key] = hits[0] if hits else None
        return self._cache[key]


# ----------------------------------------------------------------------------- export

def fk_names(obj, fks):
    sf = obj.get('summary_fields', {})
    out = {}
    for field in fks:
        if obj.get(field):
            out[field] = (sf.get(field) or {}).get('name')
    return out


def survey(aap, kind, obj):
    if not obj.get('related', {}).get('survey_spec'):
        return None
    spec = aap.get('%s/%s/survey_spec/' % (kind, obj['id']))
    return spec if spec.get('spec') else None


def warn_secrets(label, extra_vars):
    text = extra_vars if isinstance(extra_vars, str) else json.dumps(extra_vars or {})
    for line in text.splitlines():
        m = re.match(r'\s*"?([A-Za-z0-9_]+)"?\s*[:=]', line)
        if m and SECRET_KEY.search(m.group(1)):
            log('  WARNING: %s extra_vars has key "%s" that may hold a secret. Review before committing.' % (label, m.group(1)))


def export_job_template(aap, jt):
    jt = aap.get('job_templates/%s/' % jt['id'])
    creds = aap.list('job_templates/%s/credentials/' % jt['id'])
    labels = aap.list('job_templates/%s/labels/' % jt['id'])
    warn_secrets('job template "%s"' % jt['name'], jt.get('extra_vars'))
    return {
        'kind': 'job_template', 'format': FORMAT_VERSION,
        'fields': {k: jt[k] for k in JT_FIELDS if k in jt},
        'related_names': fk_names(jt, JT_FKS),
        'credentials': [{'name': c['name'],
                         'credential_type': (c.get('summary_fields', {}).get('credential_type') or {}).get('name')}
                        for c in creds],
        'labels': [l['name'] for l in labels],
        'survey_spec': survey(aap, 'job_templates', jt),
    }


def export_workflow(aap, wjt, queue):
    wjt = aap.get('workflow_job_templates/%s/' % wjt['id'])
    nodes = aap.list('workflow_job_templates/%s/workflow_nodes/' % wjt['id'])
    labels = aap.list('workflow_job_templates/%s/labels/' % wjt['id'])
    warn_secrets('workflow "%s"' % wjt['name'], wjt.get('extra_vars'))
    out_nodes = []
    for n in nodes:
        ujt = n.get('summary_fields', {}).get('unified_job_template') or {}
        utype = ujt.get('unified_job_type')
        ref = {'type': utype, 'name': ujt.get('name')}
        if utype == 'workflow_approval':
            appr = aap.get('workflow_approval_templates/%s/' % n['unified_job_template'])
            ref.update(description=appr.get('description', ''), timeout=appr.get('timeout', 0))
        elif utype == 'job':
            queue.append(('job_template', n['unified_job_template']))
        elif utype == 'workflow_job':
            queue.append(('workflow_job_template', n['unified_job_template']))
        elif utype is None:
            log('  WARNING: node %s in "%s" has no template (deleted?); it will be skipped on restore' % (n['id'], wjt['name']))
        node_creds = aap.list('workflow_job_template_nodes/%s/credentials/' % n['id'])
        out_nodes.append({
            'id': n['id'],
            'unified_job_template': ref,
            'fields': {k: n[k] for k in NODE_FIELDS if k in n},
            'related_names': fk_names(n, NODE_FKS),
            'credentials': [c['name'] for c in node_creds],
            'success_nodes': n.get('success_nodes', []),
            'failure_nodes': n.get('failure_nodes', []),
            'always_nodes': n.get('always_nodes', []),
        })
    return {
        'kind': 'workflow_job_template', 'format': FORMAT_VERSION,
        'fields': {k: wjt[k] for k in WJT_FIELDS if k in wjt},
        'related_names': fk_names(wjt, WJT_FKS),
        'labels': [l['name'] for l in labels],
        'survey_spec': survey(aap, 'workflow_job_templates', wjt),
        'nodes': out_nodes,
    }


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write('\n')


def do_export(aap, args, out_dir=None, only_names=None):
    out_dir = out_dir or args.dir
    queue = []
    if only_names is not None:            # backup-before-restore: export exactly these, no recursion
        for kind, name in only_names:
            coll = kind + 's'
            obj = aap.find(coll, name)
            if obj:
                queue.append((kind, obj['id']))
    elif args.all:
        queue += [('workflow_job_template', o['id']) for o in aap.list('workflow_job_templates/')]
        queue += [('job_template', o['id']) for o in aap.list('job_templates/')]
    else:
        wf = aap.find('workflow_job_templates', args.workflow)
        if not wf:
            raise SystemExit('Workflow job template not found: %s' % args.workflow)
        queue.append(('workflow_job_template', wf['id']))

    seen, written = set(), []
    recurse = only_names is None
    while queue:
        kind, oid = queue.pop(0)
        if (kind, oid) in seen:
            continue
        seen.add((kind, oid))
        sub = []
        if kind == 'job_template':
            data = export_job_template(aap, {'id': oid})
            folder = 'job_templates'
        else:
            data = export_workflow(aap, {'id': oid}, sub)
            folder = 'workflow_job_templates'
        if recurse:
            queue += sub
        path = os.path.join(out_dir, folder, slug(data['fields']['name']) + '.json')
        write_json(path, data)
        written.append(path)
        log('exported %-22s %s' % (kind, data['fields']['name']))
    if not written:
        log('no templates to export')
        return written
    write_json(os.path.join(out_dir, 'manifest.json'), {
        'exported_at': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'source': aap.base, 'api_prefix': aap.prefix, 'format': FORMAT_VERSION,
        'files': sorted(os.path.relpath(p, out_dir) for p in written),
    })
    log('%d template(s) written to %s' % (len(written), out_dir))
    return written


# ----------------------------------------------------------------------------- restore

def resolve_fks(aap, names, fks, label, required=()):
    body, missing = {}, []
    for field, name in names.items():
        if not name:
            continue
        obj = aap.find(fks[field], name)
        if obj:
            body[field] = obj['id']
        else:
            missing.append('%s "%s"' % (field, name))
    for field in required:
        if field not in body and field not in [m.split()[0] for m in missing]:
            missing.append('%s (not set in export)' % field)
    if missing:
        log('  WARNING: %s: not found in target AAP: %s' % (label, ', '.join(missing)))
    return body, missing


def upsert(aap, collection, fields, label):
    existing = aap.find(collection, fields['name'])
    if existing:
        aap.patch('%s/%s/' % (collection, existing['id']), fields)
        log('updated %s' % label)
        return existing['id'], False
    created = aap.post(collection + '/', fields)
    log('created %s' % label)
    aap._cache[(collection, fields['name'], ())] = created
    return created['id'], True


def apply_survey(aap, collection, oid, spec):
    if spec:
        aap.post('%s/%s/survey_spec/' % (collection, oid), spec)
        if any(q.get('type') == 'password' for q in spec.get('spec', [])):
            log('  NOTE: survey has password questions; their defaults were not exported. Set them in AAP.')


def apply_labels(aap, collection, oid, labels, org_id):
    if not labels:
        return
    have = {l['name'] for l in ([] if oid == -1 else aap.list('%s/%s/labels/' % (collection, oid)))}
    for name in labels:
        if name in have:
            continue
        if not org_id:
            log('  WARNING: label "%s" skipped (no organization)' % name)
            continue
        aap.post('%s/%s/labels/' % (collection, oid), {'name': name, 'organization': org_id})


def restore_job_template(aap, data):
    f = dict(data['fields'])
    label = 'job template "%s"' % f['name']
    ids, missing = resolve_fks(aap, data['related_names'], JT_FKS, label, required=('project',))
    if any(m.startswith('project') for m in missing):
        log('  SKIPPED %s: its project must exist first' % label)
        return False
    f.update(ids)
    if data.get('survey_spec'):
        f['survey_enabled'] = data['fields'].get('survey_enabled', True)
    oid, _ = upsert(aap, 'job_templates', f, label)
    apply_survey(aap, 'job_templates', oid, data.get('survey_spec'))
    if oid != -1:
        have = {c['name'] for c in aap.list('job_templates/%s/credentials/' % oid)}
    else:
        have = set()
    for c in data.get('credentials', []):
        if c['name'] in have:
            continue
        cred = aap.find('credentials', c['name'])
        if cred:
            aap.post('job_templates/%s/credentials/' % oid, {'id': cred['id']})
        else:
            log('  WARNING: credential "%s" (%s) not found; attach it by hand' % (c['name'], c.get('credential_type')))
    apply_labels(aap, 'job_templates', oid, data.get('labels'), ids.get('organization'))
    return True


def restore_workflow_shell(aap, data):
    f = dict(data['fields'])
    label = 'workflow "%s"' % f['name']
    ids, _ = resolve_fks(aap, data['related_names'], WJT_FKS, label)
    f.update(ids)
    oid, _ = upsert(aap, 'workflow_job_templates', f, label)
    apply_survey(aap, 'workflow_job_templates', oid, data.get('survey_spec'))
    apply_labels(aap, 'workflow_job_templates', oid, data.get('labels'), ids.get('organization'))
    return oid


def restore_workflow_nodes(aap, oid, data):
    name = data['fields']['name']
    if oid != -1:
        for n in aap.list('workflow_job_templates/%s/workflow_nodes/' % oid):
            aap.delete('workflow_job_template_nodes/%s/' % n['id'])
    new_id = {}
    for n in data['nodes']:
        ref = n['unified_job_template']
        body = dict(n['fields'])
        ids, _ = resolve_fks(aap, n.get('related_names', {}), NODE_FKS, 'node in "%s"' % name)
        body.update(ids)
        if ref['type'] == 'workflow_approval':
            node = aap.post('workflow_job_templates/%s/workflow_nodes/' % oid, body)
            aap.post('workflow_job_template_nodes/%s/create_approval_template/' % node['id'],
                     {'name': ref['name'], 'description': ref.get('description', ''), 'timeout': ref.get('timeout', 0)})
        elif ref['type'] in ('job', 'workflow_job'):
            coll = 'job_templates' if ref['type'] == 'job' else 'workflow_job_templates'
            tmpl = aap.find(coll, ref['name'])
            if not tmpl and not aap.dry_run:
                log('  WARNING: "%s" node skipped: %s "%s" not found' % (name, coll, ref['name']))
                continue
            body['unified_job_template'] = tmpl['id'] if tmpl else -1
            node = aap.post('workflow_job_templates/%s/workflow_nodes/' % oid, body)
        else:
            # project update, inventory source sync, system job: look the template up by name
            tmpl = aap.find('unified_job_templates', ref['name']) if ref.get('name') else None
            if not tmpl:
                log('  WARNING: "%s" node skipped: %s "%s" not found' % (name, ref['type'], ref.get('name')))
                continue
            body['unified_job_template'] = tmpl['id']
            node = aap.post('workflow_job_templates/%s/workflow_nodes/' % oid, body)
        new_id[n['id']] = node['id']
        for cname in n.get('credentials', []):
            cred = aap.find('credentials', cname)
            if cred:
                aap.post('workflow_job_template_nodes/%s/credentials/' % node['id'], {'id': cred['id']})
    links = 0
    for n in data['nodes']:
        if n['id'] not in new_id:
            continue
        for rel in ('success_nodes', 'failure_nodes', 'always_nodes'):
            for child in n.get(rel, []):
                if child in new_id:
                    aap.post('workflow_job_template_nodes/%s/%s/' % (new_id[n['id']], rel), {'id': new_id[child]})
                    links += 1
    log('  %s: %d node(s), %d link(s)' % (name, len(new_id), links))


def load_exports(dirname):
    out = {'job_template': [], 'workflow_job_template': []}
    for folder, kind in (('job_templates', 'job_template'), ('workflow_job_templates', 'workflow_job_template')):
        p = os.path.join(dirname, folder)
        if not os.path.isdir(p):
            continue
        for fn in sorted(os.listdir(p)):
            if fn.endswith('.json'):
                with open(os.path.join(p, fn)) as f:
                    data = json.load(f)
                if data.get('kind') == kind:
                    out[kind].append(data)
    return out


def do_restore(aap, args):
    ex = load_exports(args.dir)
    if args.only:
        wanted = set(args.only)
        ex = {k: [d for d in v if d['fields']['name'] in wanted] for k, v in ex.items()}
    total = len(ex['job_template']) + len(ex['workflow_job_template'])
    if not total:
        raise SystemExit('Nothing to restore in %s' % args.dir)
    log('Restoring %d job template(s) and %d workflow(s) to %s%s' % (
        len(ex['job_template']), len(ex['workflow_job_template']), aap.base, ' (dry run)' if aap.dry_run else ''))

    if not aap.dry_run and not args.no_backup:
        names = [('job_template', d['fields']['name']) for d in ex['job_template']] + \
                [('workflow_job_template', d['fields']['name']) for d in ex['workflow_job_template']]
        stamp = datetime.datetime.now().strftime('%Y%m%d%H%M%S')
        bdir = os.path.join(HERE, 'backup_before_restore_' + stamp)
        if do_export(aap, args, out_dir=bdir, only_names=names):
            log('current versions saved to %s' % bdir)

    ok = True
    for d in ex['job_template']:
        ok = restore_job_template(aap, d) and ok
    shells = [(restore_workflow_shell(aap, d), d) for d in ex['workflow_job_template']]
    for oid, d in shells:          # nodes after every workflow exists, so nested workflows resolve
        restore_workflow_nodes(aap, oid, d)
    log('Done.' if ok else 'Done, with skipped templates (see above).')


# ----------------------------------------------------------------------------- main

def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('-k', '--insecure', action='store_true', default=os.environ.get('AAP_INSECURE') == '1',
                   help='skip TLS certificate verification')
    p.add_argument('--dir', default=os.path.join(HERE, 'export'), help='export folder (default ./export)')
    sub = p.add_subparsers(dest='cmd', required=True)
    e = sub.add_parser('export', help='pull templates from AAP into JSON files')
    e.add_argument('--workflow', default=DEFAULT_WORKFLOW, help='workflow job template name')
    e.add_argument('--all', action='store_true', help='every workflow and job template')
    r = sub.add_parser('restore', help='create or update templates in AAP from the JSON files')
    r.add_argument('--only', action='append', help='restore only this template name (repeatable)')
    r.add_argument('--dry-run', action='store_true', help='show the writes without making them')
    r.add_argument('--no-backup', action='store_true', help='do not back up templates before overwriting')
    args = p.parse_args()

    url = os.environ.get('AAP')
    if not url:
        raise SystemExit('Set AAP to your AAP URL, e.g. export AAP=https://aap.example.com')
    token = os.environ.get('AAP_TOKEN')
    user = os.environ.get('AAP_USER', 'admin')
    password = None
    if not token:
        password = os.environ.get('AAP_PASSWORD') or getpass.getpass('AAP password for %s: ' % user)
    aap = AAP(url, os.environ.get('AAP_API_PREFIX', '/api/controller/v2'), user, password, token,
              args.insecure, dry_run=getattr(args, 'dry_run', False))
    if args.cmd == 'export':
        do_export(aap, args)
    else:
        do_restore(aap, args)


if __name__ == '__main__':
    main()

# AAP template backup and restore

`aap_templates.py` backs up Ansible Automation Platform workflow and job templates to JSON in this folder, and restores them to the same AAP or another one. It needs only Python 3 (standard library).

```
app_templates/
├── aap_templates.py
└── export/
    ├── manifest.json                     when, from where, which files
    ├── workflow_job_templates/<name>.json   fields, survey, labels, nodes and their links
    └── job_templates/<name>.json            fields, survey, labels, credential names
```

## What is (and isn't) exported

* **Workflow job templates**: fields, survey, labels, every node (job template, nested workflow, approval step, project/inventory sync), node prompts, and success / failure / always links.
* **Job templates** that the workflow runs: fields (playbook, extra vars, prompts, options), survey, labels, and the **names** of attached credentials.
* Inventory, project, execution environment and organization are stored **by name**. They are not exported and must exist in the target AAP.
* **No secrets.** Credentials are referenced by name; AAP never returns credential values or password-survey defaults (it shows `$encrypted$`). The export warns when an `extra_vars` key looks like a secret (`password`, `token`, …). Review the files before you commit, because this repository is public.

## Set up

```bash
export AAP=https://aap.example.com      # your AAP URL
export AAP_USER=admin                   # password is prompted (or set AAP_PASSWORD), or use AAP_TOKEN
export AAP_CA_BUNDLE=~/lab-ca.pem       # internal CA, or pass -k to skip verification on a trusted lab network
# AAP 2.4 or older: export AAP_API_PREFIX=/api/v2
```

## Back up

```bash
cd app_templates
./aap_templates.py export                                   # default workflow + everything it runs
./aap_templates.py export --workflow "Some other workflow"
./aap_templates.py export --all                             # every workflow and job template
git add export && git commit -m "Back up AAP templates" && git push
```

Run it again whenever the templates change; `git diff` then shows exactly what changed in AAP.

## Restore

```bash
cd app_templates
./aap_templates.py restore --dry-run      # list the API calls it would make
./aap_templates.py restore                # create or update everything in ./export
./aap_templates.py restore --only "Create LDEV, Map to ESXi Server and create Datastore"
```

How it works:

1. Before changing anything, it exports the current version of every template it is about to overwrite to `backup_before_restore_<timestamp>/` (skip with `--no-backup`). To undo a restore: `./aap_templates.py --dir backup_before_restore_<timestamp> restore`.
2. Job templates are matched by name: updated if they exist, created if not. Inventory, project, execution environment, organization and credentials are looked up by name. A job template whose project is missing is skipped; a missing credential is reported so you can attach it by hand.
3. Workflows are created or updated, then **their nodes are replaced**: existing nodes are deleted and rebuilt from the export with the same links. Approval steps are recreated with their name, description and timeout.
4. Surveys and labels are applied.

The user running the restore needs admin rights on the templates (or Organization admin), and use on the inventory, project and credentials.

## Restoring into a different AAP

Create the organization, project (synced), inventory, execution environment and credentials with the **same names** first, then run `restore`. Anything it cannot find by name is listed as a warning.

/**
 * Script Include: AAPClient
 * ---------------------------------------------------------------------------
 * Where:        System Definition > Script Includes > New
 * Name:         AAPClient
 * API name:     global.AAPClient
 * Client callable: false
 * Accessible from: All application scopes
 *
 * Talks to the Red Hat Ansible Automation Platform (AAP) controller REST API:
 *   - looks up a workflow job template by name or id
 *   - reads its survey so values are sent with the right types
 *   - launches it with extra_vars
 *   - reads the workflow job status
 *
 * Settings come from System Properties (sys_properties), created in step 2 of the README:
 *   aap.base_url            e.g. https://aap.lab.example.com   (no trailing slash needed)
 *   aap.api_prefix          /api/controller/v2  for AAP 2.5+ (platform gateway)
 *                           /api/v2             for AAP 2.4 and older
 *   aap.basic_auth_profile  sys_id of a Basic Auth Configuration (sys_auth_profile_basic) holding the AAP service account
 *   aap.mid_server          (optional) MID Server name, if AAP is not reachable from the internet
 */
var AAPClient = Class.create();
AAPClient.prototype = {

    initialize: function() {
        this.baseUrl = (gs.getProperty('aap.base_url', '') + '').replace(/\/+$/, '');
        this.apiPrefix = gs.getProperty('aap.api_prefix', '/api/controller/v2');
        this.authProfile = gs.getProperty('aap.basic_auth_profile', '');
        this.midServer = gs.getProperty('aap.mid_server', '');
        this.timeoutMs = 60000;
        this.log = 'AAPClient';
        if (!this.baseUrl) throw new Error('System property aap.base_url is not set');
        if (!this.authProfile) throw new Error('System property aap.basic_auth_profile is not set');
    },

    /* ---------- low-level HTTP ---------- */

    /** "Basic <base64(user:password)>" from the sys_auth_profile_basic record named in aap.basic_auth_profile. Cached per instance. */
    _basicAuthHeader: function() {
        if (this._authHeader) return this._authHeader;
        var prof = new GlideRecord('sys_auth_profile_basic');
        if (!prof.get(this.authProfile))
            throw new Error('Basic Auth profile ' + this.authProfile + ' (aap.basic_auth_profile) not found');
        var user = prof.getValue('username');
        var pass = prof.password.getDecryptedValue();
        if (!user || !pass) throw new Error('Basic Auth profile ' + prof.getValue('name') + ' has no username or password');
        this._authHeader = 'Basic ' + GlideStringUtil.base64Encode(user + ':' + pass);
        return this._authHeader;
    },

    _request: function(method, path, body) {
        var r = new sn_ws.RESTMessageV2();
        r.setHttpMethod(method);
        r.setEndpoint(this.baseUrl + this.apiPrefix + path);
        // Preemptive Basic auth header. setAuthenticationProfile('basic', ...) waits for a 401
        // challenge before sending credentials; through a MID Server AAP's 401 has no challenge,
        // so the header never goes out. Building it ourselves works direct and via MID.
        r.setRequestHeader('Authorization', this._basicAuthHeader());
        r.setRequestHeader('Accept', 'application/json');
        r.setRequestHeader('Content-Type', 'application/json');
        r.setHttpTimeout(this.timeoutMs);
        if (this.midServer) r.setMIDServer(this.midServer);
        if (body) r.setRequestBody(JSON.stringify(body));

        var resp = r.execute();
        var status = resp.getStatusCode();
        var raw = resp.getBody();
        var json = null;
        try { json = JSON.parse(raw); } catch (e) { /* non-JSON body */ }

        var result = {
            status: status,
            ok: status >= 200 && status < 300,
            body: json,
            raw: raw,
            error: resp.haveError() ? resp.getErrorMessage() : ''
        };
        if (!result.ok) {
            gs.error(this.log + ': ' + method + ' ' + path + ' -> HTTP ' + status + ' ' + result.error + ' ' + raw);
        }
        return result;
    },

    /* ---------- template lookup ---------- */

    /** Accepts a numeric id or the exact template name. Returns the template object. */
    getWorkflowTemplate: function(idOrName) {
        var res;
        if (/^\d+$/.test(idOrName + '')) {
            res = this._request('GET', '/workflow_job_templates/' + idOrName + '/');
            if (!res.ok) throw new Error('Workflow template ' + idOrName + ' not found (HTTP ' + res.status + ')');
            return res.body;
        }
        res = this._request('GET', '/workflow_job_templates/?name=' + encodeURIComponent(idOrName));
        if (!res.ok) throw new Error('Template lookup failed (HTTP ' + res.status + '): ' + res.raw);
        if (!res.body || !res.body.results || res.body.results.length === 0)
            throw new Error('No workflow job template named "' + idOrName + '"');
        return res.body.results[0];
    },

    /** Returns [{variable, type, required, question_name, default, choices}] or [] if no survey. */
    getSurveySpec: function(templateId) {
        var res = this._request('GET', '/workflow_job_templates/' + templateId + '/survey_spec/');
        if (!res.ok || !res.body || !res.body.spec) return [];
        return res.body.spec;
    },

    /** Handy for a background script: shows what the template expects. */
    describeTemplate: function(idOrName) {
        var t = this.getWorkflowTemplate(idOrName);
        return {
            id: t.id,
            name: t.name,
            survey_enabled: t.survey_enabled,
            ask_variables_on_launch: t.ask_variables_on_launch,
            survey: this.getSurveySpec(t.id).map(function(q) {
                return { variable: q.variable, type: q.type, required: q.required, question: q.question_name, default: q['default'], choices: q.choices };
            })
        };
    },

    /* ---------- building extra_vars ---------- */

    /**
     * Collects every catalog / record producer variable on the record (current.variables)
     * into a plain object. Reference variables are sent by display value (e.g. the ESXi host name).
     */
    variablesFromRecord: function(gr) {
        var out = {};
        if (gr.variables === undefined || gr.variables === null) return out;   // the variables object is falsy in Rhino, so no !gr.variables
        for (var name in gr.variables) {
            var el = gr.variables[name];
            if (el === null || el === undefined) continue;
            // '' + ... turns Java strings into JS strings; JSON.stringify drops Java strings, sending {}
            var val = '' + el.toString();
            var disp = (typeof el.getDisplayValue === 'function') ? '' + el.getDisplayValue() : val;
            // sys_id-looking value => reference / lookup variable, send what the user saw
            if (/^[0-9a-f]{32}$/.test(val) && disp) val = disp;
            if (val === '') continue;
            out['' + name] = val;
        }
        return out;
    },

    /** Casts values to the survey's types so AAP's survey validation accepts them. */
    _coerceToSurvey: function(vars, spec) {
        var byName = {};
        spec.forEach(function(q) { byName[q.variable] = q; });
        for (var k in vars) {
            var q = byName[k];
            if (!q) continue;
            var v = vars[k];
            if (q.type === 'integer' && v !== '' && !isNaN(v)) vars[k] = parseInt(v, 10);
            else if (q.type === 'float' && v !== '' && !isNaN(v)) vars[k] = parseFloat(v);
            else if (q.type === 'multiselect' && typeof v === 'string') vars[k] = v.split(',').map(function(s) { return s.trim(); });
            else if (typeof v !== 'string' && q.type !== 'multiselect') vars[k] = v + '';
        }
        return vars;
    },

    /* ---------- launch + status ---------- */

    /**
     * Launches the workflow job template.
     * Returns { ok, jobId, jobUrl, status, sent, dropped, missing, message }
     */
    launchWorkflow: function(idOrName, extraVars) {
        var t = this.getWorkflowTemplate(idOrName);
        var spec = t.survey_enabled ? this.getSurveySpec(t.id) : [];
        var vars = this._coerceToSurvey(JSON.parse(JSON.stringify(extraVars || {})), spec);

        // AAP silently ignores vars that are neither survey questions nor allowed by
        // "Prompt on launch" for Variables. Filter them here so the log says so.
        var dropped = [];
        if (!t.ask_variables_on_launch) {
            var allowed = {};
            spec.forEach(function(q) { allowed[q.variable] = true; });
            for (var k in vars) {
                if (!allowed[k]) { dropped.push(k); delete vars[k]; }
            }
        }
        var missing = spec.filter(function(q) {
            return q.required && (vars[q.variable] === undefined || vars[q.variable] === '') && (q['default'] === undefined || q['default'] === '');
        }).map(function(q) { return q.variable; });

        if (missing.length) {
            return { ok: false, jobId: '', jobUrl: '', status: 'not_launched', sent: vars, dropped: dropped, missing: missing,
                     message: 'Required survey answers missing: ' + missing.join(', ') };
        }

        var res = this._request('POST', '/workflow_job_templates/' + t.id + '/launch/', { extra_vars: vars });
        if (!res.ok) {
            return { ok: false, jobId: '', jobUrl: '', status: 'launch_failed', sent: vars, dropped: dropped, missing: [],
                     message: 'AAP returned HTTP ' + res.status + ': ' + (res.raw || res.error) };
        }
        var jobId = res.body.workflow_job || res.body.id;
        var ignored = res.body.ignored_fields && res.body.ignored_fields.extra_vars;
        return {
            ok: true,
            jobId: jobId + '',
            jobUrl: this.jobUiUrl(jobId),
            status: res.body.status || 'pending',
            sent: vars,
            dropped: dropped,
            missing: [],
            message: 'Launched "' + t.name + '" as workflow job ' + jobId +
                     (dropped.length ? '. Not sent (not in survey): ' + dropped.join(', ') : '') +
                     (ignored ? '. AAP ignored: ' + JSON.stringify(ignored) : '')
        };
    },

    /** Returns { status, finished, failed, jobUrl }. status: pending|waiting|running|successful|failed|error|canceled */
    getWorkflowJob: function(jobId) {
        var res = this._request('GET', '/workflow_jobs/' + jobId + '/');
        if (!res.ok) return { status: 'unknown', finished: false, failed: false, jobUrl: this.jobUiUrl(jobId) };
        var s = res.body.status;
        return {
            status: s,
            finished: ['successful', 'failed', 'error', 'canceled'].indexOf(s) > -1,
            failed: res.body.failed === true || ['failed', 'error', 'canceled'].indexOf(s) > -1,
            elapsed: res.body.elapsed,
            jobUrl: this.jobUiUrl(jobId)
        };
    },

    /** Link to the job output page in the AAP UI (2.5+ path; 2.4 uses /#/jobs/workflow/<id>/output). */
    jobUiUrl: function(jobId) {
        if (this.apiPrefix.indexOf('/api/controller') === 0)
            return this.baseUrl + '/execution/jobs/workflow/' + jobId + '/output';
        return this.baseUrl + '/#/jobs/workflow/' + jobId + '/output';
    },

    type: 'AAPClient'
};

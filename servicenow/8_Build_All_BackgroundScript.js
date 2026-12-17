/**
 * ONE-SHOT BUILD: run in System Definition > Scripts - Background (scope: global).
 * Needs: AAPClient Script Include + aap.* system properties already in place (they are).
 * Safe to run again: every record is found-or-created by name, and existing ones are updated.
 *
 * Creates:
 *   1. Choice "Storage" (storage) on change_request.category
 *   2. Fields on change_request: u_aap_job_id, u_aap_job_status, u_aap_job_url
 *   3. Catalog category "Storage" + Record Producer "Provision VSP storage to ESXi" (21 variables, defaults from your YAML)
 *   4. Event aap.change.approved, Business Rule "AAP - launch on change approval", Script Action "AAP - launch workflow"
 *   5. Scheduled job "AAP - track workflow job status" (every minute: updates the change, work notes, moves it to Review on success)
 *   6. Property aap.workflow_template (the AAP template name)
 */
(function () {
    var TEMPLATE = 'Create LDEV, Map to ESXi Server and create Datastore';
    var PRODUCER = 'Provision VSP storage to ESXi';
    function log(m) { gs.print('[AAP build] ' + m); }

    function upsert(table, query, values) {
        var gr = new GlideRecord(table);
        for (var q in query) gr.addQuery(q, query[q]);
        gr.query();
        var isNew = !gr.next();
        if (isNew) { gr.initialize(); for (var q2 in query) gr.setValue(q2, query[q2]); }
        for (var k in values) gr.setValue(k, values[k]);
        var id = isNew ? gr.insert() : (gr.update(), gr.getUniqueValue());
        log((isNew ? 'created ' : 'updated ') + table + ' ' + JSON.stringify(query) + ' -> ' + id);
        return id;
    }

    /* 6. property */
    upsert('sys_properties', { name: 'aap.workflow_template' }, { value: TEMPLATE, type: 'string', description: 'AAP workflow job template launched when a storage change is approved' });

    /* 1. category choice */
    upsert('sys_choice', { name: 'change_request', element: 'category', value: 'storage', language: 'en' }, { label: 'Storage', sequence: 100, inactive: false });

    /* 2. fields (inserting sys_dictionary creates the column) */
    [['u_aap_job_id', 'AAP job ID', 40], ['u_aap_job_status', 'AAP job status', 40], ['u_aap_job_url', 'AAP job URL', 255]].forEach(function (f) {
        var d = new GlideRecord('sys_dictionary');
        d.addQuery('name', 'change_request'); d.addQuery('element', f[0]); d.query();
        if (d.next()) { log('field exists ' + f[0]); return; }
        d.initialize();
        d.setValue('name', 'change_request'); d.setValue('element', f[0]); d.setValue('column_label', f[1]);
        d.setValue('internal_type', f[0] == 'u_aap_job_url' ? 'url' : 'string'); d.setValue('max_length', f[2]);
        d.insert();
        log('created field ' + f[0]);
    });

    /* 3. catalog category + record producer */
    var cat = new GlideRecord('sc_catalog'); cat.addQuery('title', 'Service Catalog'); cat.query();
    var catalogId = cat.next() ? cat.getUniqueValue() : '';
    var categoryId = upsert('sc_category', { title: 'Storage', sc_catalog: catalogId }, { active: true, description: 'Hitachi VSP storage requests' });

    var producerScript =
        "current.category = 'storage';\n" +
        "current.type = 'normal';\n" +
        "current.short_description = 'Provision ' + producer.ldev_size + ' GB VSP datastore ' + producer.datastore_name + ' on ' + producer.esxi_hostname;\n" +
        "current.description = 'Requested via ServiceNow catalog. Storage ' + producer.storage_serial + ' pool ' + producer.ldev_pool_id +\n" +
        "    ', cluster ' + producer.cluster_name + ', host groups ' + producer.hostgroup_port_1 + ' / ' + producer.hostgroup_port_2 +\n" +
        "    '. On approval, Ansible Automation Platform runs: ' + gs.getProperty('aap.workflow_template');\n";

    var producerId = upsert('sc_cat_item_producer', { name: PRODUCER }, {
        table_name: 'change_request',
        short_description: 'Create an LDEV on Hitachi VSP One Block, map it to an ESXi cluster and create a VMFS datastore. Runs automatically in Ansible Automation Platform once the change is approved.',
        script: producerScript,
        sc_catalogs: catalogId,
        category: categoryId,
        active: true
    });
    upsert('sc_cat_item_category', { sc_cat_item: producerId, sc_category: categoryId }, {});

    // type: 6 single line text, 5 select box, 26 email
    var HMO = '54,63,68,91,110,114,135';
    var V = [
        ['datastore_name', 'Datastore name', 6, 'VSP-Demo-DS'],
        ['ldev_size', 'LDEV size (GB)', 6, '20'],
        ['ldev_pool_id', 'DP pool ID', 6, '0'],
        ['esxi_hostname', 'ESXi host (FQDN)', 6, 'esxi01.example.com'],
        ['cluster_name', 'vSphere cluster', 6, 'DC1-ESXi-Cluster'],
        ['datastore_type', 'Datastore type', 5, 'vmfs', ['vmfs']],
        ['primary_storage_serial', 'Primary storage serial', 6, '123456'],
        ['storage_serial', 'Storage serial', 6, '123456'],
        ['storage_address', 'Storage management address', 6, '192.0.2.10'],
        ['hostgroup_name_1', 'Host group 1 name', 6, 'DC1-ESXi-Cluster'],
        ['hostgroup_port_1', 'Host group 1 port', 6, 'CL1-A'],
        ['hostgroup_host_mode_1', 'Host group 1 host mode', 5, 'VMWARE_EXTENSION', ['VMWARE_EXTENSION', 'VMWARE']],
        ['hostgroup_host_mode_options_1', 'Host group 1 host mode options (comma separated)', 6, HMO],
        ['hostgroup_name_2', 'Host group 2 name', 6, 'DC1-ESXi-Cluster'],
        ['hostgroup_port_2', 'Host group 2 port', 6, 'CL2-A'],
        ['hostgroup_host_mode_2', 'Host group 2 host mode', 5, 'VMWARE_EXTENSION', ['VMWARE_EXTENSION', 'VMWARE']],
        ['hostgroup_host_mode_options_2', 'Host group 2 host mode options (comma separated)', 6, HMO],
        ['vcenter_validate_certs', 'Validate vCenter certificate', 5, 'false', ['false', 'true']],
        ['sn_severity', 'Incident severity', 5, '2', ['1', '2', '3']],
        ['sn_priority', 'Incident priority', 5, '2', ['1', '2', '3', '4', '5']],
        ['sn_notify_email', 'Notify e-mail', 26, 'storage-team@example.com']
    ];
    V.forEach(function (v, i) {
        var qid = upsert('item_option_new', { cat_item: producerId, name: v[0] }, {
            question_text: v[1], type: v[2], default_value: v[3], order: (i + 1) * 100, mandatory: true, active: true
        });
        if (v[4]) v[4].forEach(function (c, j) {
            upsert('question_choice', { question: qid, value: c }, { text: c, order: (j + 1) * 100 });
        });
    });

    /* 4. event, business rule, script action */
    upsert('sysevent_register', { event_name: 'aap.change.approved' }, { table: 'change_request', description: 'Storage change approved: launch the AAP workflow' });

    upsert('sys_script', { name: 'AAP - launch on change approval', collection: 'change_request' }, {
        when: 'after', action_update: true, action_insert: false, advanced: true, active: true, order: 500,
        condition: "current.approval.changesTo('approved') && current.category == 'storage' && current.u_aap_job_id.nil()",
        script: "(function executeRule(current, previous) {\n    gs.eventQueue('aap.change.approved', current, gs.getProperty('aap.workflow_template'), '');\n})(current, previous);"
    });

    var launchScript = [
        "(function () {",
        "    var chg = new GlideRecord('change_request');",
        "    if (!chg.get(current.getUniqueValue()) || !chg.u_aap_job_id.nil()) return;   // already launched",
        "    try {",
        "        var aap = new global.AAPClient();",
        "        var vars = aap.variablesFromRecord(chg);",
        "        vars.snow_change_number = '' + chg.getValue('number');",
        "        vars.snow_change_sys_id = '' + chg.getUniqueValue();",
        "        var res = aap.launchWorkflow(event.parm1 || gs.getProperty('aap.workflow_template'), vars);",
        "        if (res.ok) {",
        "            chg.u_aap_job_id = res.jobId;",
        "            chg.u_aap_job_status = res.status;",
        "            chg.u_aap_job_url = res.jobUrl;",
        "            chg.work_notes = 'Ansible Automation Platform: ' + res.message + '\\n' + res.jobUrl + '\\n\\nVariables sent:\\n' + JSON.stringify(res.sent, null, 2);",
        "        } else {",
        "            chg.u_aap_job_status = 'launch_failed';",
        "            chg.work_notes = 'Ansible Automation Platform launch FAILED: ' + res.message;",
        "        }",
        "    } catch (e) {",
        "        chg.u_aap_job_status = 'launch_failed';",
        "        chg.work_notes = 'Ansible Automation Platform launch FAILED: ' + e;",
        "    }",
        "    chg.update();",
        "    // Move to Implement in a separate update, so a state-model rule cannot block the notes above",
        "    if (chg.u_aap_job_status != 'launch_failed' && chg.getValue('state') == '-2') { chg.setValue('state', '-1'); chg.update(); }",
        "})();"
    ].join('\n');
    upsert('sysevent_script_action', { name: 'AAP - launch workflow' }, { event_name: 'aap.change.approved', script: launchScript, active: true, order: 100 });

    /* 5. status tracker */
    var trackScript = [
        "var chg = new GlideRecord('change_request');",
        "chg.addNotNullQuery('u_aap_job_id');",
        "chg.addQuery('u_aap_job_status', 'IN', 'new,pending,waiting,running,unknown');",
        "chg.query();",
        "if (chg.hasNext()) {",
        "    var aap = new global.AAPClient();",
        "    while (chg.next()) {",
        "        var j = aap.getWorkflowJob(chg.getValue('u_aap_job_id'));",
        "        if (j.status == chg.getValue('u_aap_job_status')) continue;",
        "        chg.u_aap_job_status = j.status;",
        "        if (j.finished && !j.failed) {",
        "            chg.work_notes = 'Ansible Automation Platform workflow job ' + chg.u_aap_job_id + ' SUCCESSFUL. LDEV created, mapped to ' + chg.variables.cluster_name + ' and datastore ' + chg.variables.datastore_name + ' created.\\n' + j.jobUrl;",
        "        } else if (j.finished) {",
        "            chg.work_notes = 'Ansible Automation Platform workflow job ' + chg.u_aap_job_id + ' ended ' + j.status.toUpperCase() + '. Check ' + j.jobUrl;",
        "        } else {",
        "            chg.work_notes = 'Ansible Automation Platform workflow job ' + chg.u_aap_job_id + ' is ' + j.status + '.';",
        "        }",
        "        chg.update();",
        "        if (j.finished && !j.failed && chg.getValue('state') == '-1') { chg.setValue('state', '0'); chg.setValue('close_code', 'successful'); chg.setValue('close_notes', 'Provisioned automatically by Ansible Automation Platform job ' + chg.u_aap_job_id); chg.update(); }",
        "    }",
        "}"
    ].join('\n');
    upsert('sysauto_script', { name: 'AAP - track workflow job status' }, {
        run_type: 'periodically', run_period: '1970-01-01 00:01:00', run_start: new GlideDateTime().getValue(), script: trackScript, active: true
    });

    log('DONE. Catalog: /sp?id=sc_cat_item&sys_id=' + producerId);
})();

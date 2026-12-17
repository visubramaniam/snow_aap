/**
 * Flow Designer Action: "Launch AAP Workflow"  -> Script step
 * ---------------------------------------------------------------------------
 * Action inputs (Action Inputs tab):
 *   change_request   Reference (change_request)   mandatory
 *   template         String  default: Create LDEV, Map to ESXi Server and create Datastore
 *   extra_vars_json  String  (optional) JSON that overrides / adds variables, e.g. {"pool_id": 1}
 *
 * Script step input variables (left panel of the Script step, map with the data pill picker):
 *   change_sys_id   <- action input change_request (sys_id)
 *   template        <- action input template
 *   extra_vars_json <- action input extra_vars_json
 *
 * Script step output variables (create all as String unless noted):
 *   ok (True/False), job_id, job_url, status, message, sent_vars
 * Then map the same names to the Action Outputs.
 */
(function execute(inputs, outputs) {
    var gr = new GlideRecord('change_request');
    if (!gr.get(inputs.change_sys_id)) {
        outputs.ok = false;
        outputs.status = 'not_launched';
        outputs.message = 'Change request ' + inputs.change_sys_id + ' not found';
        return;
    }

    var aap = new global.AAPClient();

    // 1. All record-producer / catalog variables on the change (names must match the AAP survey variable names)
    var vars = aap.variablesFromRecord(gr);

    // 2. Optional overrides / constants from the flow
    if (inputs.extra_vars_json) {
        var extra = JSON.parse(inputs.extra_vars_json);
        for (var k in extra) vars[k] = extra[k];
    }

    // 3. Change context, so the playbook can reference the change in the Incident it creates.
    //    Sent only if the template has "Prompt on launch" ticked for Variables, or a survey question with this name.
    vars.snow_change_number = gr.getValue('number');
    vars.snow_change_sys_id = gr.getUniqueValue();

    var res = aap.launchWorkflow(inputs.template, vars);

    outputs.ok = res.ok;
    outputs.job_id = res.jobId;
    outputs.job_url = res.jobUrl;
    outputs.status = res.status;
    outputs.message = res.message;
    outputs.sent_vars = JSON.stringify(res.sent, null, 2);
})(inputs, outputs);

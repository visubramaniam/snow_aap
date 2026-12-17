/**
 * ALTERNATIVE (no Flow Designer): Business Rule + Event + Script Action
 * ---------------------------------------------------------------------------
 * Use this if you prefer pure JavaScript over a Flow. Do not use both, or the template launches twice.
 *
 * Why an event: an "async" Business Rule cannot see `previous`, so it cannot tell that approval
 * just changed to Approved. An "after" rule can, and it hands the slow REST call to an event
 * so the approver's save is not blocked.
 */

/* ---- A. Event Registry (System Policy > Events > Registry > New) ----
 *   Event name: aap.change.approved    Table: change_request
 */

/* ---- B. Business Rule ----
 *   Name: Launch AAP on change approval    Table: change_request
 *   When: after   Update: checked   Advanced: checked
 *   Condition (Advanced tab):
 *     current.approval.changesTo('approved') && current.category == 'storage'
 *   (adjust the category check, or test current.cat_item / a variable, so only storage changes fire)
 */
(function executeRule(current, previous) {
    gs.eventQueue('aap.change.approved', current, 'Create LDEV, Map to ESXi Server and create Datastore', '');
})(current, previous);

/* ---- C. Script Action (System Policy > Events > Script Actions > New) ----
 *   Name: Launch AAP workflow    Event name: aap.change.approved    Active: checked
 *   Script:
 */
(function() {
    var aap = new global.AAPClient();
    var vars = aap.variablesFromRecord(current);
    vars.snow_change_number = current.getValue('number');
    vars.snow_change_sys_id = current.getUniqueValue();

    var res = aap.launchWorkflow(event.parm1, vars);

    var chg = new GlideRecord('change_request');
    if (!chg.get(current.getUniqueValue())) return;
    if (res.ok) {
        chg.work_notes = 'Ansible Automation Platform: ' + res.message + '\n' + res.jobUrl +
                         '\nVariables sent:\n' + JSON.stringify(res.sent, null, 2);
        chg.setValue('u_aap_job_id', res.jobId);   // optional custom field, remove if you don't create it
    } else {
        chg.work_notes = 'Ansible Automation Platform launch FAILED: ' + res.message;
    }
    chg.update();
})();

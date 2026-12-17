/**
 * Flow Designer Action: "Get AAP Workflow Job Status"  -> Script step
 * ---------------------------------------------------------------------------
 * Action input:            job_id (String, mandatory)
 * Script step input:       job_id <- action input job_id
 * Script step outputs:     status (String), finished (True/False), failed (True/False), job_url (String)
 * Map them to Action Outputs with the same names.
 */
(function execute(inputs, outputs) {
    var aap = new global.AAPClient();
    var j = aap.getWorkflowJob(inputs.job_id);
    outputs.status = j.status;
    outputs.finished = j.finished;
    outputs.failed = j.failed;
    outputs.job_url = j.jobUrl;
})(inputs, outputs);

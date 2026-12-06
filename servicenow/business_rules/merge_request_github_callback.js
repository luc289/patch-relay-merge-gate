/*
 * Business Rule: Merge Request - GitHub status callback
 * Table: x_coax_merge_request   When: async   Insert: true   Update: true   Order: 200
 * Condition: current.approval.changes() || current.operation() == 'insert'
 *
 * Single place that talks back to GitHub: any approval change (flow approval, auto-approve,
 * policy deny, manual approve/reject, supersede/cancel) sets the commit status on the head SHA.
 * Async so a slow GitHub call never blocks the approver or the REST API.
 */
(function executeRule(current, previous /*null when async*/) {
    var util = new MergeGateUtil();
    var r = util.postCommitStatus(current);

    var gr = new GlideRecord(MergeGateUtil.TABLE);
    if (gr.get(current.getUniqueValue())) {
        gr.setWorkflow(false);           // don't retrigger this rule or the flow
        gr.setValue('gh_status', r.state || 'error');
        gr.setValue('gh_status_http', r.http);
        gr.work_notes = 'GitHub commit status "' + util.context + '" set to ' + r.state + ' (HTTP ' + r.http + ')';
        gr.update();
    }
})(current, previous);

/*
 * Scripted REST resource: GET /api/x_coax_merge/merge_gate/merge-requests?repo=owner/name&pr=12
 */
(function process(/*RESTAPIRequest*/ request, /*RESTAPIResponse*/ response) {
    if (!gs.hasRole('x_coax_merge.integration')) {
        response.setStatus(403);
        response.setBody({ errors: ['Missing role x_coax_merge.integration'] });
        return;
    }
    var repo = request.queryParams.repo ? String(request.queryParams.repo) : '';
    var pr = request.queryParams.pr ? parseInt(String(request.queryParams.pr), 10) : 0;
    if (!repo || !(pr > 0)) {
        response.setStatus(400);
        response.setBody({ errors: ['repo and pr query parameters are required'] });
        return;
    }

    var gr = new GlideRecord(MergeGateUtil.TABLE);
    gr.addQuery('repo', repo);
    gr.addQuery('pr_number', pr);
    gr.orderByDesc('sys_created_on');
    gr.setLimit(1);
    gr.query();
    if (!gr.next()) {
        response.setStatus(404);
        response.setBody({ errors: ['No merge request for ' + repo + '#' + pr] });
        return;
    }

    response.setBody({
        sys_id: gr.getUniqueValue(),
        number: gr.getValue('number'),
        head_sha: gr.getValue('head_sha'),
        approval_mode: gr.getValue('approval_mode'),
        approval: gr.getValue('approval'),
        approver_group: gr.getDisplayValue('approver_group'),
        secondary_group: gr.getDisplayValue('secondary_group'),
        gh_status: gr.getValue('gh_status'),
        active: gr.getValue('active') === '1'
    });
})(request, response);

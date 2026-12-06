/*
 * Scripted REST resource: POST /api/x_coax_merge/merge_gate/merge-requests
 */
(function process(/*RESTAPIRequest*/ request, /*RESTAPIResponse*/ response) {
    if (!gs.hasRole('x_coax_merge.integration')) {
        response.setStatus(403);
        response.setBody({ errors: ['Missing role x_coax_merge.integration'] });
        return;
    }
    var util = new MergeGateUtil();
    var p;
    try {
        p = request.body.data;
    } catch (e) {
        response.setStatus(400);
        response.setBody({ errors: ['Body must be valid JSON'] });
        return;
    }

    var errors = util.validate(p);
    if (errors.length) {
        response.setStatus(400);
        response.setBody({ errors: errors });
        return;
    }

    var res = util.upsertFromPayload(p);
    var gr = res.gr;
    var trace = {};
    try { trace = JSON.parse(gr.getValue('decision_trace') || '{}'); } catch (ignore) {}

    response.setStatus(res.created ? 201 : 200);
    response.setBody({
        sys_id: gr.getUniqueValue(),
        number: gr.getValue('number'),
        record_url: gs.getProperty('glide.servlet.uri') + 'nav_to.do?uri=' + MergeGateUtil.TABLE + '.do?sys_id=' + gr.getUniqueValue(),
        approval_mode: gr.getValue('approval_mode'),
        approval: gr.getValue('approval'),
        approver_group: gr.getDisplayValue('approver_group'),
        secondary_group: gr.getDisplayValue('secondary_group'),
        decision_rule: trace.rule || '',
        created: res.created
    });
})(request, response);

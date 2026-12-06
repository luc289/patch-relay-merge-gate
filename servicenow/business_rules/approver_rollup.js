/*
 * Business Rule: Merge Request - approver rollup
 * Table: sysapproval_approver   When: after   Update: true   Order: 100
 * Condition: current.state.changes() && current.source_table == 'x_coax_merge_request'
 *
 * Only used when x_coax_merge.approval_engine = script. With the Flow engine,
 * Ask for Approval does this itself; the rule then exits because approval is no longer "requested".
 */
(function executeRule(current, previous) {
    if (gs.getProperty('x_coax_merge.approval_engine', 'script') !== 'script') return;
    new MergeGateUtil().rollup(current.getValue('document_id'));
})(current, previous);

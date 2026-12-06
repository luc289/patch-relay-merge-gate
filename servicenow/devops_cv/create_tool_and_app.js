/*
 * DevOps Change Velocity: GitHub tool + application for the merge-gate repo.
 *
 * Run: Scripts - Background, as admin (sn_devops.admin), scope = global.
 * DRY_RUN = true first: it prints what it would do and which fields exist on your version.
 *
 * What it does
 *   1. Creates (or reuses) a GitHub tool record in sn_devops_tool named TOOL_NAME.
 *   2. Creates (or reuses) a DevOps application in sn_devops_app named APP_NAME,
 *      linked to the Patch Relay business application when that field exists.
 *   3. Prints the tool sys_id (= SN_ORCHESTRATION_TOOL_ID for GitHub secrets).
 *
 * What it deliberately does NOT do
 *   Connecting the tool (credential, auth method, webhooks, repo/pipeline discovery) is done in
 *   DevOps workspace / DevOps Change Velocity on the tool record ("Connect" / "Configure").
 *   That wizard creates the credential, connection alias and webhooks consistently; scripting
 *   those records directly is version-dependent and unsupported.
 *
 * Field names differ between DevOps Change Velocity versions, so this script checks each
 * field with isValidField() and finds the tool-integration reference by table, not by name.
 */
(function () {
    var DRY_RUN = true;
    var TOOL_NAME = 'GitHub - Patch Relay Merge Gate';
    var TOOL_URL = 'https://github.com';
    var APP_NAME = 'Patch Relay Merge Gate';
    var BUSINESS_APP = 'Patch Relay';   // cmdb_ci_business_app created by the Patch Relay demo script
    var out = [];

    function tableOk(t) { return new GlideRecord(t).isValid(); }
    function setIf(gr, field, value) {
        if (value === undefined || value === null || value === '') return;
        if (gr.isValidField(field)) { gr.setValue(field, value); out.push('   set ' + field + ' = ' + value); }
        else out.push('   (field ' + field + ' not on ' + gr.getTableName() + ', skipped)');
    }
    function refFieldTo(table, targetTable) {
        var d = new GlideRecord('sys_dictionary');
        d.addQuery('name', table);
        d.addQuery('internal_type', 'reference');
        d.addQuery('reference', targetTable);
        d.setLimit(1); d.query();
        return d.next() ? d.getValue('element') : '';
    }

    if (!tableOk('sn_devops_tool') || !tableOk('sn_devops_app')) {
        gs.print('DevOps Change Velocity tables not found. Install DevOps Change Velocity from the Store first.');
        return;
    }

    // ---------- 1. Tool ----------
    var tool = new GlideRecord('sn_devops_tool');
    var toolExists = tool.get('name', TOOL_NAME);
    out.push((toolExists ? 'reuse' : 'create') + ' sn_devops_tool "' + TOOL_NAME + '"');
    if (!toolExists) {
        tool.initialize();
        tool.setValue('name', TOOL_NAME);

        // Tool type: the integration record named GitHub, wherever the tool's reference points
        var integTable = '';
        ['sn_devops_tool_integration', 'sn_devops_integration'].forEach(function (t) {
            if (!integTable && new GlideRecord(t).isValid() && refFieldTo('sn_devops_tool', t)) integTable = t;
        });
        if (integTable) {
            var ti = new GlideRecord(integTable);
            ti.addQuery('name', 'GitHub');
            ti.setLimit(1); ti.query();
            if (ti.next()) setIf(tool, refFieldTo('sn_devops_tool', integTable), ti.getUniqueValue());
            else out.push('   !! no "GitHub" record in ' + integTable + ' — pick the tool type in the UI');
        } else {
            out.push('   !! tool-integration reference not found — pick the tool type in the UI');
        }
        setIf(tool, 'url', TOOL_URL);
        setIf(tool, 'description', 'Merge gate demo repo: PR approval via x_coax_merge + prod change via DevOps CV');
    }
    var toolId = toolExists ? tool.getUniqueValue() : (DRY_RUN ? '(dry-run)' : tool.insert());

    // ---------- 2. Application ----------
    var app = new GlideRecord('sn_devops_app');
    var appExists = app.get('name', APP_NAME);
    out.push((appExists ? 'reuse' : 'create') + ' sn_devops_app "' + APP_NAME + '"');
    if (!appExists) {
        app.initialize();
        app.setValue('name', APP_NAME);
        setIf(app, 'description', 'Patch Relay merge gate: GitHub PR approval and production change automation');

        var ba = new GlideRecord('cmdb_ci_business_app');
        if (ba.get('name', BUSINESS_APP)) {
            var baField = refFieldTo('sn_devops_app', 'cmdb_ci_business_app');
            if (baField) setIf(app, baField, ba.getUniqueValue());
            else out.push('   (no business-app reference on sn_devops_app, link it in the UI if needed)');
        }
        // Owner / manager if present on this version
        setIf(app, 'owner', gs.getUserID());
        setIf(app, 'manager', gs.getUserID());
    }
    var appId = appExists ? app.getUniqueValue() : (DRY_RUN ? '(dry-run)' : app.insert());

    out.push('');
    out.push('Tool sys_id (SN_ORCHESTRATION_TOOL_ID): ' + toolId);
    out.push('App sys_id: ' + appId);
    out.push('');
    out.push('Next, in DevOps workspace / Change Velocity:');
    out.push(' 1. Open tool "' + TOOL_NAME + '" > Connect: auth = GitHub App (JWT/OAuth) or token, org/account = luc289.');
    out.push(' 2. Discover / import the repository patch-relay-merge-gate and its workflows (deploy-prod).');
    out.push(' 3. Open app "' + APP_NAME + '" > add the repository and the deploy-prod pipeline.');
    out.push(' 4. On the pipeline, map step "ServiceNow change" as a change-control step.');
    out.push(' 5. Tool record > Copy token -> GitHub secret SN_DEVOPS_INTEGRATION_TOKEN.');
    gs.print((DRY_RUN ? '[DRY RUN]\n' : '') + out.join('\n'));
})();

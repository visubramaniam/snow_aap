/**
 * Run in System Definition > Scripts - Background (scope: global)
 * Step 1 proves ServiceNow can reach AAP and shows the survey variable names
 * your record producer variables must use.
 * Step 2 (commented out) launches the template for real with test values.
 */
var aap = new AAPClient();
var info = aap.describeTemplate('Create LDEV, Map to ESXi Server and create Datastore');
gs.print(JSON.stringify(info, null, 2));

/* Step 2: real launch with test values (replace the example values with your own)
var res = aap.launchWorkflow(info.id, {
    primary_storage_serial: '123456',
    storage_serial: '123456',
    storage_address: '192.0.2.10',
    ldev_size: '20',
    ldev_pool_id: '0',
    esxi_hostname: 'esxi01.example.com',
    cluster_name: 'DC1-ESXi-Cluster',
    datastore_name: 'SNOW-Test-01',
    datastore_type: 'vmfs',
    vcenter_validate_certs: 'false',
    hostgroup_name_1: 'DC1-ESXi-Cluster', hostgroup_port_1: 'CL1-A',
    hostgroup_host_mode_1: 'VMWARE_EXTENSION', hostgroup_host_mode_options_1: '54,63,68,91,110,114,135',
    hostgroup_name_2: 'DC1-ESXi-Cluster', hostgroup_port_2: 'CL2-A',
    hostgroup_host_mode_2: 'VMWARE_EXTENSION', hostgroup_host_mode_options_2: '54,63,68,91,110,114,135',
    sn_severity: '2', sn_priority: '2',
    sn_notify_email: 'storage-team@example.com'
});
gs.print(JSON.stringify(res, null, 2));
*/

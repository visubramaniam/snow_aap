# ServiceNow → Red Hat Ansible Automation Platform: provision VSP storage on change approval

When a storage **Change Request** is approved in ServiceNow, this integration launches an **Ansible Automation Platform (AAP)** workflow job template that:

1. creates an LDEV on Hitachi VSP One Block,
2. maps it to the ESXi cluster's host groups,
3. creates a VMFS datastore in vSphere, and
4. raises a ServiceNow Incident with the result.

ServiceNow follows the AAP job, writes progress into the change's work notes, and moves the change to **Review** when the job succeeds.

```
Requester ──► Catalog item "Provision VSP storage to ESXi"   (variables = AAP survey answers)
                  │ creates
                  ▼
           Change Request (category = Storage) ──► approver approves
                  │ approval changes to "approved"
                  ▼
           Business Rule ──► event aap.change.approved ──► Script Action
                  │   POST /api/controller/v2/workflow_job_templates/<id>/launch/  {extra_vars}
                  │   change gets AAP job id / status / URL, state → Implement
                  ▼
           Scheduled job (every minute): GET /workflow_jobs/<id>/
                  │   work note on each status change
                  ▼
           success → state Review, close code Successful      failure → work note with the job link
```

Everything on the ServiceNow side is plain JavaScript and the REST API (`sn_ws.RESTMessageV2`). No IntegrationHub spoke is needed.

## Repository layout

| Path | What it is | Where it runs |
|---|---|---|
| `servicenow/1_ScriptInclude_AAPClient.js` | AAP REST client: template lookup, survey read, type casting, launch, job status | ServiceNow Script Include (global) |
| `servicenow/5_BackgroundScript_TestConnection.js` | Connectivity test; prints the template id and survey variables. Optional real launch. | Scripts - Background |
| `servicenow/8_Build_All_BackgroundScript.js` | **One-shot build** of the whole ServiceNow side (see step 5) | Scripts - Background |
| `servicenow/9_Storage_Category_Icon_BackgroundScript.js` | Optional: icon for the "Storage" catalog category | Scripts - Background |
| `servicenow/2_FlowAction_LaunchAAPWorkflow.js` | Alternative: script step for a Flow Designer "Launch AAP Workflow" action | Flow Designer |
| `servicenow/3_FlowAction_GetAAPJobStatus.js` | Alternative: script step for a Flow Designer "Get AAP Job Status" action | Flow Designer |
| `servicenow/4_Alternative_BusinessRule_and_ScriptAction.js` | Reference copy of the Business Rule + Script Action pattern that file 8 builds | ServiceNow |
| `aap/6_AAP_Survey_Spec.json` | 21-question survey for the AAP workflow template | AAP |
| `aap/7_apply_survey.sh` | Applies that survey to the template through the AAP API | Any shell that reaches AAP |
| `app_templates/aap_templates.py` | Backs up the AAP workflow and job templates to JSON, and restores them (see [app_templates/README.md](app_templates/README.md)) | Any machine that reaches AAP |
| `icons/` | PNG icons for the catalog category (file 9 embeds the same images) | |

> **Example values.** Hostnames, IP addresses, serial numbers and e-mail addresses in the scripts (`aap.example.com`, `esxi01.example.com`, `192.0.2.10`, `123456`, `storage-team@example.com`) are placeholders. Replace them with your own before you run anything (see [Values to change](#values-to-change)). No credentials are stored in this repository: AAP credentials live in AAP, and the ServiceNow service account password lives encrypted in a Basic Auth profile.

## Prerequisites

* **ServiceNow** instance (tested on a Personal Developer Instance, Australia release) with admin rights.
* **AAP 2.5+** (platform gateway; API prefix `/api/controller/v2`). AAP 2.4 and older work too with prefix `/api/v2`.
* An AAP **workflow job template** named `Create LDEV, Map to ESXi Server and create Datastore` (or change the name in the scripts) that uses the `hitachivantara.vspone_block` collection for the storage steps and `servicenow.itsm` for the incident.
* **Network path** from ServiceNow to AAP over HTTPS. If AAP is only reachable inside your lab, install a **MID Server** on a lab VM that can reach it.

## Setup

### 1. AAP: service account

1. Create a local AAP user, for example `svc_servicenow`.
2. On the workflow template, **User Access**: give it the **Execute** role. That is enough; AAP runs the inner job templates as the workflow.

### 2. AAP: survey on the workflow template

The workflow takes its inputs as survey answers, which ServiceNow sends as `extra_vars`. Survey answers override `vars_files` and `group_vars`, so existing YAML values stay as defaults and no playbook change is needed.

1. Edit the `default` values in `aap/6_AAP_Survey_Spec.json` to match your environment.
2. From a machine that can reach AAP:

   ```bash
   cd aap
   AAP=https://aap.example.com AAP_USER=admin ./7_apply_survey.sh   # prompts for the password
   ```

   The script finds the template, backs up any existing survey to `survey_backup_<id>_<timestamp>.json`, posts the new survey, turns on **Survey** and **Prompt on launch > Variables** (so `snow_change_number` and `snow_change_sys_id` reach the playbook), then lists the variables. It uses `curl -k`; remove `-k` if your AAP certificate is trusted.

Survey variables:

| Variable | AAP type | Notes |
|---|---|---|
| `primary_storage_serial`, `storage_serial` | integer | VSP serial number |
| `storage_address` | text | Storage management address |
| `ldev_size` | integer | GB |
| `ldev_pool_id` | integer 0–127 | DP pool |
| `esxi_hostname` | text | ESXi host FQDN |
| `cluster_name` | text | vSphere cluster |
| `datastore_name` | text | |
| `datastore_type` | multiple choice | `vmfs` |
| `vcenter_validate_certs` | multiple choice | `false` / `true` (arrives as a string; use `| bool` in `when:`) |
| `hostgroup_name_1` / `_2` | text | |
| `hostgroup_port_1` / `_2` | text | e.g. `CL1-A` / `CL2-A` |
| `hostgroup_host_mode_1` / `_2` | multiple choice | `VMWARE_EXTENSION`, `VMWARE` |
| `hostgroup_host_mode_options_1` / `_2` | multi-select | 54, 63, 68, 91, 110, 114, 135 |
| `sn_severity` | integer 1–3 | Incident severity |
| `sn_priority` | integer 1–5 | Incident priority |
| `sn_notify_email` | text | Who the playbook notifies |

A survey multi-select sends a list of strings (`["54","63",...]`). If the host group task complains about the type, use `"{{ hostgroup_host_mode_options_1 | map('int') | list }}"` in the playbook.

Quick API check:

```bash
AAP=https://aap.example.com
curl -sk -u svc_servicenow "$AAP/api/controller/v2/workflow_job_templates/?name=Create%20LDEV,%20Map%20to%20ESXi%20Server%20and%20create%20Datastore" \
  | jq '.results[0] | {id, survey_enabled, ask_variables_on_launch}'
```

### 3. ServiceNow: MID Server (only if AAP is not internet-reachable)

1. **MID Server > Downloads**: download the installer that matches your instance's release and install it on a Linux VM that reaches AAP.
2. Start it, then on **MID Server > Servers** open the record and **Validate** it. Its status must be **Up** and **Validated**.
3. Note the MID Server's **name** as shown in that list. It goes in `aap.mid_server` below.

If the MID Server stays Down after an instance upgrade, reinstall it from the current download; an older build is not compatible with a newer instance.

### 4. ServiceNow: credential, properties, Script Include

1. **System Security > Basic Auth Configuration > New** (`sys_auth_profile_basic`): Name `AAP Service Account`, the AAP user from step 1 and its password. Save, then copy the record's **sys_id** (right-click the header > Copy sys_id).
2. **System Properties** (`sys_properties.list` > New, type string):

   | Name | Value |
   |---|---|
   | `aap.base_url` | `https://aap.example.com` |
   | `aap.api_prefix` | `/api/controller/v2` (or `/api/v2` on AAP ≤ 2.4) |
   | `aap.basic_auth_profile` | sys_id from 4.1 |
   | `aap.mid_server` | MID Server name from step 3, or leave empty |

3. **System Definition > Script Includes > New**: Name `AAPClient`, Application **Global**, Accessible from **All application scopes**, paste `servicenow/1_ScriptInclude_AAPClient.js`.

   It must be in the **global** scope: it reads the decrypted password from the Basic Auth profile and sends a pre-emptive `Authorization: Basic …` header. `setAuthenticationProfile('basic', …)` only answers a 401 challenge, and through a MID Server AAP replies *"Authentication credentials were not provided"* without one.

4. **System Definition > Scripts - Background** (scope global): paste `servicenow/5_BackgroundScript_TestConnection.js` and **Run**. You should see the template id and its 21 survey variables. Fix connectivity (certificate, MID Server, credentials) before going on. To try a real launch, uncomment step 2 in that script and set your own values.

### 5. ServiceNow: build the catalog item, rules and tracker (one script)

**Scripts - Background** (scope global): edit the default values in the `V` list of `servicenow/8_Build_All_BackgroundScript.js` (they should match the survey defaults), paste it, and **Run**. It is safe to run again: each record is found by name and updated.

It creates:

| Record | Name |
|---|---|
| Choice on `change_request.category` | `Storage` (`storage`) |
| Fields on `change_request` | `u_aap_job_id`, `u_aap_job_status`, `u_aap_job_url` |
| Catalog category | `Storage` (in Service Catalog) |
| Record Producer (table `change_request`) | `Provision VSP storage to ESXi`, 21 variables named exactly like the survey |
| Event | `aap.change.approved` |
| Business Rule (after update, `change_request`) | `AAP - launch on change approval`: fires when approval changes to *approved*, category is storage and no job has been launched |
| Script Action | `AAP - launch workflow`: launches the template, fills the AAP fields and a work note, moves the change to *Implement* |
| Scheduled job (every minute) | `AAP - track workflow job status`: polls running jobs, adds work notes, moves successful changes to *Review* with close code *Successful* |
| System property | `aap.workflow_template` = the AAP template name |

The script prints the catalog item URL at the end.

Optional:
* Run `servicenow/9_Storage_Category_Icon_BackgroundScript.js` to give the Storage category an icon.
* If your catalog homepage does not show the Storage category, also add the item to a category that is shown (Catalog item > Categories).
* Add the AAP fields (`AAP job ID`, `AAP job status`, `AAP job URL`) to the Change form layout.

### 6. Test end to end

1. Open the catalog item (Service Portal `/sp` or the classic catalog) **Provision VSP storage to ESXi**, fill it in and submit. A Normal change in category Storage is created.
2. On the change, **Request Approval**, then approve it as the approver.
3. Within a few seconds the change gets a work note with the AAP job link, and the job shows as running in AAP.
4. When the job finishes (about 6 minutes in testing), the change moves to **Review** and the playbook's Incident appears.

## Alternative: Flow Designer instead of the Business Rule

If you prefer Flow Designer, skip step 5's Business Rule, Script Action and scheduled job (or deactivate them) and build:

1. Action **Launch AAP Workflow**: inputs `change_request` (Reference > Change Request), `template` (String), `extra_vars_json` (String). Script step with inputs `change_sys_id`, `template`, `extra_vars_json`; paste `servicenow/2_FlowAction_LaunchAAPWorkflow.js`. Outputs `ok`, `job_id`, `job_url`, `status`, `message`, `sent_vars`.
2. Action **Get AAP Workflow Job Status**: input `job_id`; paste `servicenow/3_FlowAction_GetAAPJobStatus.js`. Outputs `status`, `finished`, `failed`, `job_url`.
3. Flow **Launch AAP storage provisioning on approval** (run as System User). Trigger: Change Request **Updated**, Approval is Approved AND Category is storage, run **Once**. Steps: launch; if ok, work note + state Implement; *Do the following until* finished (wait 30 s, get status, max ~60 loops); then update the change to Review on success or add a failure note.

Do not run both the flow and the Business Rule: the change would launch twice.

## Values to change

| Placeholder | Where | Replace with |
|---|---|---|
| `https://aap.example.com` | `aap.base_url` property, `aap/7_apply_survey.sh` (`AAP=`) | Your AAP URL |
| `Create LDEV, Map to ESXi Server and create Datastore` | files 5, 8, 2, `7_apply_survey.sh` | Your workflow template name |
| `123456` | survey JSON, files 5 and 8 | VSP serial number |
| `192.0.2.10` | survey JSON, files 5 and 8 | Storage management address |
| `esxi01.example.com`, `DC1-ESXi-Cluster`, `VSP-Demo-DS`, `CL1-A`/`CL2-A` | survey JSON, files 5 and 8 | Your ESXi host, cluster, datastore, ports |
| `storage-team@example.com` | survey JSON, files 5 and 8 | Notification address |

## Back up and restore the AAP templates

`app_templates/` holds a JSON backup of the workflow template and the job templates it runs, and a script to restore them by name into the same or another AAP:

```bash
cd app_templates
AAP=https://aap.example.com AAP_USER=admin ./aap_templates.py export     # back up
AAP=https://aap.example.com AAP_USER=admin ./aap_templates.py restore    # restore
```

Details in [app_templates/README.md](app_templates/README.md).

## Troubleshooting

* **System Logs > Outbound HTTP Requests** shows every AAP call and its status code. AAPClient also logs under source `AAPClient`.
* `401` *Authentication credentials were not provided*: an older AAPClient that uses `setAuthenticationProfile`; re-paste file 1, and make sure it is in the global scope.
* `401` *Invalid username/password*: wrong user or password in the Basic Auth profile, or the account is not a local AAP user.
* `403`: the service account lacks **Execute** on the workflow template.
* `400` *expected to be an integer*: a survey type mismatch; check the variable names in the catalog item match the survey.
* *Required survey answers missing*: a catalog variable name differs from the survey `variable`.
* Timeouts or *Connection refused*: ServiceNow cannot reach AAP; use a MID Server and set `aap.mid_server`.
* Work note *"Not sent (not in survey): …"*: those variables are not survey questions; tick **Prompt on launch > Variables** on the template if you want them passed.
* Nothing happens on approval: check the change's category is `storage`, the `AAP - launch on change approval` rule is active, and `u_aap_job_id` is empty.

## Related

* [`hitachivantara.vspone_block`](https://galaxy.ansible.com/ui/repo/published/hitachivantara/vspone_block/): certified Ansible collection for VSP One Block (LDEVs, host groups, mapping).
* [`servicenow.itsm`](https://galaxy.ansible.com/ui/repo/published/servicenow/itsm/): certified collection the workflow uses to create the Incident.

#!/usr/bin/env bash
# Adds the survey to the AAP workflow template and enables it.
# Usage: AAP_USER=admin ./7_apply_survey.sh      (prompts for the password)
# Run from a machine that can reach AAP. Set AAP=https://your-aap-host first. -k is for an AAP with an internal CA; drop it if the cert is trusted.
set -euo pipefail
AAP="${AAP:-https://aap.example.com}"
API="$AAP/api/controller/v2"
TEMPLATE="Create LDEV, Map to ESXi Server and create Datastore"
read -r -s -p "AAP password for ${AAP_USER:=admin}: " AAP_PASS; echo
C=(curl -sSk -u "$AAP_USER:$AAP_PASS" -H "Content-Type: application/json")

ID=$("${C[@]}" -G "$API/workflow_job_templates/" --data-urlencode "name=$TEMPLATE" | python3 -c 'import sys,json; r=json.load(sys.stdin)["results"]; print(r[0]["id"] if r else "")')
[ -n "$ID" ] || { echo "Template not found: $TEMPLATE"; exit 1; }
echo "Workflow template id: $ID"

# Back up any existing survey first
"${C[@]}" "$API/workflow_job_templates/$ID/survey_spec/" > "survey_backup_${ID}_$(date +%Y%m%d%H%M%S).json" || true

"${C[@]}" -X POST "$API/workflow_job_templates/$ID/survey_spec/" -d @"$(dirname "$0")/6_AAP_Survey_Spec.json" -o /dev/null -w "survey_spec: HTTP %{http_code}\n"
"${C[@]}" -X PATCH "$API/workflow_job_templates/$ID/" -d '{"survey_enabled": true, "ask_variables_on_launch": true}' -o /dev/null -w "enable survey: HTTP %{http_code}\n"

echo "Survey variables now on the template:"
"${C[@]}" "$API/workflow_job_templates/$ID/survey_spec/" | python3 -c 'import sys,json; [print(" ",q["variable"],"(",q["type"],")") for q in json.load(sys.stdin)["spec"]]'

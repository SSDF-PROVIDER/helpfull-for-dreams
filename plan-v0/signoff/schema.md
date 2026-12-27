# Database schema

82 tables, read from the database itself (`npm run signoff`). The migrations in `app/db/migrations` are the source.

## account_recoveries

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| status | text | no |
| report_token_hash | text | yes |
| created_at | timestamp with time zone | no |
| reviewed_by | uuid | yes |
| reviewed_at | timestamp with time zone | yes |
| reject_reason | text | yes |
| apply_after | timestamp with time zone | yes |
| applied_at | timestamp with time zone | yes |
| cancelled_at | timestamp with time zone | yes |

## app_meta

| Column | Type | Empty allowed |
|---|---|---|
| key | text | no |
| value | text | no |

## approver_conflicts

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| approver_person_id | uuid | no |
| student_person_id | uuid | no |
| reason | text | no |
| added_by | uuid | no |
| added_at | timestamp with time zone | no |
| removed_by | uuid | yes |
| removed_at | timestamp with time zone | yes |

## approvers

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| limit_paise | bigint | no |
| daily_cap_paise | bigint | no |
| health_cleared | boolean | no |
| status | text | no |
| pause_reason | text | yes |
| term_until | timestamp with time zone | no |
| last_active_at | timestamp with time zone | no |
| created_by | uuid | no |
| approved_by | uuid | no |
| created_at | timestamp with time zone | no |
| updated_at | timestamp with time zone | no |
| last_assigned_at | timestamp with time zone | yes |

## audit_events

| Column | Type | Empty allowed |
|---|---|---|
| seq | bigint | no |
| occurred_at | timestamp with time zone | no |
| actor_person_id | uuid | yes |
| actor_role | text | yes |
| action | text | no |
| entity_type | text | no |
| entity_id | text | no |
| subject_person_id | uuid | yes |
| field_names | ARRAY | no |
| changes_enc | jsonb | no |
| reason | text | yes |
| ip | text | yes |
| device | text | yes |
| request_id | text | yes |
| prev_hash | text | no |
| hash | text | no |

## auth_attempts

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| ip | text | no |
| at | timestamp with time zone | no |
| ok | boolean | no |

## backup_runs

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| kind | text | no |
| finished_at | timestamp with time zone | no |
| detail | text | no |

## bank_account_versions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| student_person_id | uuid | no |
| version | integer | no |
| holder_name_enc | text | yes |
| account_number_enc | text | yes |
| upi_id_enc | text | yes |
| account_last4 | text | no |
| ifsc | text | no |
| proof_document_id | uuid | no |
| status | text | no |
| change_request_id | uuid | yes |
| created_at | timestamp with time zone | no |
| checked_by | uuid | yes |
| checked_at | timestamp with time zone | yes |
| check_note | text | yes |
| effective_from | timestamp with time zone | yes |
| purged_at | timestamp with time zone | yes |

## bank_statement_imports

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| file_sha256 | text | no |
| period_from | date | no |
| period_to | date | no |
| opening_balance_paise | bigint | no |
| closing_balance_paise | bigint | no |
| lines_total | integer | no |
| lines_new | integer | no |
| uploaded_by | uuid | no |
| uploaded_at | timestamp with time zone | no |
| expected_balance_paise | bigint | yes |
| difference_paise | bigint | yes |
| accepted_difference_paise | bigint | yes |
| signoff_action_id | uuid | yes |

## bank_statement_lines

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| import_id | uuid | no |
| line_no | integer | no |
| txn_date | date | no |
| direction | text | no |
| amount_paise | bigint | no |
| reference | text | no |
| narration | text | no |
| balance_paise | bigint | yes |
| fingerprint | text | no |
| matched_type | text | no |
| matched_id | uuid | yes |
| matched_by | uuid | yes |
| matched_at | timestamp with time zone | yes |
| note | text | yes |
| purged_at | timestamp with time zone | yes |

## bill_checks

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| outcome | text | no |
| paid_paise | bigint | no |
| bill_paise | bigint | yes |
| note | text | yes |
| checked_by | uuid | no |
| checker_role | text | no |
| checked_at | timestamp with time zone | no |
| recovery | text | yes |
| recovery_decided_by | uuid | yes |
| recovery_decided_at | timestamp with time zone | yes |

## categories

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| created_at | timestamp with time zone | no |

## category_names

| Column | Type | Empty allowed |
|---|---|---|
| category_id | uuid | no |
| name_key | text | no |

## category_versions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| category_id | uuid | no |
| version | integer | no |
| name | text | no |
| group_name | text | no |
| description | text | no |
| support_period | text | no |
| min_paise | bigint | no |
| typical_paise | bigint | no |
| max_paise | bigint | no |
| claim_types | ARRAY | no |
| health | boolean | no |
| emergency | boolean | no |
| retired | boolean | no |
| created_by | uuid | yes |
| approved_by | uuid | yes |
| action_id | uuid | yes |
| reason | text | yes |
| created_at | timestamp with time zone | no |
| open_from | date | yes |
| open_until | date | yes |
| quotation_required | boolean | no |
| review_cycle | text | yes |
| review_day | smallint | yes |

## claim_assignments

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| claim_id | uuid | no |
| approver_person_id | uuid | no |
| assigned_at | timestamp with time zone | no |
| due_at | timestamp with time zone | no |
| ended_at | timestamp with time zone | yes |
| end_reason | text | yes |

## claim_details

| Column | Type | Empty allowed |
|---|---|---|
| claim_id | uuid | no |
| purpose | text | no |
| bill_number | text | no |
| vendor | text | no |
| bill_date | date | yes |
| items | jsonb | no |
| declaration_version | text | yes |
| declaration_at | timestamp with time zone | yes |
| updated_at | timestamp with time zone | no |
| course_end_date | date | yes |
| bill_key | text | yes |
| emergency_kind | text | yes |
| total_cost_paise | bigint | yes |
| other_funding_paise | bigint | yes |
| other_funding_note | text | no |
| instalments | jsonb | no |

## claim_events

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| claim_id | uuid | no |
| kind | text | no |
| from_status | text | yes |
| to_status | text | yes |
| actor_person_id | uuid | yes |
| actor_role | text | no |
| reason | text | yes |
| occurred_at | timestamp with time zone | no |
| pool_free_paise | bigint | yes |

## claim_flags

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| claim_id | uuid | no |
| kind | text | no |
| matched_claim_id | uuid | yes |
| detail | text | no |
| created_at | timestamp with time zone | no |

## claim_reviews

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| reviewer_person_id | uuid | no |
| asked_by | uuid | no |
| question | text | no |
| asked_at | timestamp with time zone | no |
| advice | text | yes |
| advice_note | text | yes |
| advised_at | timestamp with time zone | yes |
| withdrawn_by | uuid | yes |
| withdrawn_at | timestamp with time zone | yes |

## claim_routing

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| claim_id | uuid | no |
| route | text | no |
| reasons | ARRAY | no |
| second_approval | boolean | no |
| rule_version | integer | no |
| autos_before | integer | no |
| decided_at | timestamp with time zone | no |

## claim_transitions

| Column | Type | Empty allowed |
|---|---|---|
| from_status | text | no |
| to_status | text | no |

## claims

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| student_person_id | uuid | no |
| category_version_id | uuid | no |
| claim_type | text | no |
| amount_requested_paise | bigint | yes |
| amount_approved_paise | bigint | yes |
| status | text | no |
| rule_version | integer | no |
| academic_year_end | integer | yes |
| created_at | timestamp with time zone | no |
| submitted_at | timestamp with time zone | yes |
| status_changed_at | timestamp with time zone | no |
| timer_due_at | timestamp with time zone | yes |
| timer_to | text | yes |
| first_part_pct | integer | yes |
| proof_due_at | timestamp with time zone | yes |
| bill_clock_started_at | timestamp with time zone | yes |
| bill_due_at | timestamp with time zone | yes |
| bill_clock_paused_at | timestamp with time zone | yes |
| bill_extended_at | timestamp with time zone | yes |
| bill_extended_by | uuid | yes |
| bill_extension_reason | text | yes |
| linked_claim_id | uuid | yes |
| recurring_claim_id | uuid | yes |
| recurring_month | text | yes |
| assigned_approver_id | uuid | yes |
| assigned_at | timestamp with time zone | yes |
| later_support_id | uuid | yes |

## consents

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| person_id | uuid | no |
| kind | text | no |
| version | text | no |
| accepted_at | timestamp with time zone | no |
| ip | text | yes |

## contact_change_requests

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| field | text | no |
| status | text | no |
| report_token_hash | text | no |
| created_at | timestamp with time zone | no |
| verified_at | timestamp with time zone | yes |
| apply_after | timestamp with time zone | yes |
| applied_at | timestamp with time zone | yes |
| cancelled_at | timestamp with time zone | yes |
| cancel_reason | text | yes |

## course_proof_reviews

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| outcome | text | no |
| note | text | yes |
| reviewed_by | uuid | no |
| reviewed_at | timestamp with time zone | no |

## course_reflections

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| student_person_id | uuid | no |
| answers_enc | text | no |
| submitted_at | timestamp with time zone | no |

## deduction_takings

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| deduction_id | uuid | no |
| claim_id | uuid | no |
| amount_paise | bigint | no |
| taken_at | timestamp with time zone | no |
| undone_at | timestamp with time zone | yes |

## document_versions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| document_id | uuid | no |
| version | integer | no |
| content_type | text | no |
| size_bytes | integer | no |
| sha256 | text | no |
| content_enc | bytea | yes |
| scan_status | text | no |
| scanned_at | timestamp with time zone | yes |
| uploaded_by | uuid | no |
| uploaded_at | timestamp with time zone | no |
| purged_at | timestamp with time zone | yes |

## documents

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| owner_person_id | uuid | no |
| kind | text | no |
| subject_type | text | no |
| subject_id | text | no |
| created_by | uuid | no |
| created_at | timestamp with time zone | no |

## donations

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| donor_person_id | uuid | no |
| amount_paise | bigint | no |
| mode | text | no |
| bank_reference | text | no |
| received_on | date | no |
| status | text | no |
| recorded_by | uuid | no |
| recorded_at | timestamp with time zone | no |
| confirmed_via | text | yes |
| confirmed_by | uuid | yes |
| confirmed_at | timestamp with time zone | yes |
| statement_line_id | text | yes |
| cancelled_by | uuid | yes |
| cancelled_at | timestamp with time zone | yes |
| cancel_reason | text | yes |
| reversed_by | uuid | yes |
| reversed_at | timestamp with time zone | yes |
| reverse_reason | text | yes |
| reverse_approved_by | uuid | yes |

## emergency_claims

| Column | Type | Empty allowed |
|---|---|---|
| claim_id | uuid | no |
| proof_due_at | timestamp with time zone | no |
| proof_received_at | timestamp with time zone | yes |
| overdue_noted_at | timestamp with time zone | yes |

## erasure_requests

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| requested_at | timestamp with time zone | no |
| status | text | no |
| ended_at | timestamp with time zone | yes |

## error_events

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| occurred_at | timestamp with time zone | no |
| source | text | no |
| location | text | no |
| error_type | text | no |
| fingerprint | text | no |

## exceptional_decisions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| to_status | text | no |
| amount_paise | bigint | yes |
| reasons | ARRAY | no |
| rationale | text | no |
| decided_by | uuid | no |
| decided_as | text | no |
| decided_at | timestamp with time zone | no |

## fake_outbox

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| channel | text | no |
| recipient | text | no |
| body | text | no |
| created_at | timestamp with time zone | no |

## fallback_applications

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| token_hash | text | no |
| status | text | no |
| attempt_no | integer | no |
| proof_type | text | no |
| passing_year | integer | no |
| password_hash | text | no |
| mobile_verified | boolean | no |
| image_enc | bytea | yes |
| image_mime | text | yes |
| image_sha256 | text | yes |
| scan_status | text | no |
| reject_reason | text | yes |
| decided_by | uuid | yes |
| decided_at | timestamp with time zone | yes |
| image_delete_after | timestamp with time zone | yes |
| created_at | timestamp with time zone | no |
| updated_at | timestamp with time zone | no |
| card_flags | ARRAY | no |
| card_look | bytea | yes |

## graduation_reviews

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| person_id | uuid | no |
| academic_year_end | integer | no |
| decision | text | no |
| reason | text | yes |
| extended_to | integer | yes |
| decided_by | uuid | no |
| decided_at | timestamp with time zone | no |

## incident_notes

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| incident_id | uuid | no |
| written_by | uuid | no |
| note_enc | text | no |
| status_to | text | yes |
| written_at | timestamp with time zone | no |

## incidents

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| reporter_person_id | uuid | no |
| reporter_role | text | no |
| kind | text | no |
| report_enc | text | no |
| created_at | timestamp with time zone | no |
| status | text | no |
| status_changed_at | timestamp with time zone | yes |

## instalment_date_changes

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| part_no | integer | no |
| due_on | date | no |
| reason | text | no |
| changed_by | uuid | no |
| changed_at | timestamp with time zone | no |

## job_runs

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| job | text | no |
| slot_at | timestamp with time zone | no |
| status | text | no |
| attempts | integer | no |
| started_at | timestamp with time zone | no |
| finished_at | timestamp with time zone | yes |
| result | jsonb | yes |
| error | text | yes |

## later_support

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| student_person_id | uuid | no |
| category_id | uuid | no |
| amount_paise | bigint | no |
| condition | text | no |
| proposed_by | uuid | no |
| proposed_at | timestamp with time zone | no |
| status | text | no |
| decided_by | uuid | yes |
| decided_at | timestamp with time zone | yes |
| decision_note | text | yes |

## ledger_accounts

| Column | Type | Empty allowed |
|---|---|---|
| code | text | no |
| normal | text | no |
| balance_paise | bigint | no |

## ledger_entries

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| transaction_id | uuid | no |
| account | text | no |
| amount_paise | bigint | no |

## ledger_transactions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| kind | text | no |
| ref | text | yes |
| source_type | text | yes |
| source_id | text | yes |
| memo | text | yes |
| reverses | uuid | yes |
| created_by | uuid | yes |
| created_at | timestamp with time zone | no |

## lifecycle_markers

| Column | Type | Empty allowed |
|---|---|---|
| key | text | no |
| done_at | timestamp with time zone | no |

## messages

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| claim_id | uuid | no |
| ticket_id | uuid | yes |
| from_person_id | uuid | no |
| from_role | text | no |
| body_enc | text | no |
| sent_at | timestamp with time zone | no |

## notification_deliveries

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| notification_id | uuid | no |
| channel | text | no |
| channel_order | integer | no |
| status | text | no |
| attempts | integer | no |
| scheduled_for | timestamp with time zone | no |
| sent_at | timestamp with time zone | yes |
| error | text | yes |
| dlt_template_id | text | yes |

## notifications

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| template | text | no |
| category | text | no |
| vars | jsonb | no |
| created_at | timestamp with time zone | no |
| read_at | timestamp with time zone | yes |
| dedupe_key | text | yes |

## otp_codes

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| purpose | text | no |
| person_id | uuid | no |
| code_hash | text | no |
| expires_at | timestamp with time zone | no |
| attempts | integer | no |
| used_at | timestamp with time zone | yes |
| created_at | timestamp with time zone | no |

## payment_batch_items

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| batch_id | uuid | no |
| claim_id | uuid | no |
| tranche_no | integer | no |
| amount_paise | bigint | no |
| bank_account_version_id | uuid | no |
| payee_index | text | no |
| reference | text | no |
| status | text | no |
| payment_id | uuid | yes |
| cancelled_by | uuid | yes |
| cancelled_at | timestamp with time zone | yes |
| cancel_reason | text | yes |

## payment_batches

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| format | text | no |
| mode | text | no |
| from_account | text | no |
| created_by | uuid | no |
| created_at | timestamp with time zone | no |
| file_sha256 | text | no |

## payment_hold_releases

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| payee_index | text | no |
| released_by | uuid | no |
| note | text | no |
| released_at | timestamp with time zone | no |

## payment_openings

| Column | Type | Empty allowed |
|---|---|---|
| claim_id | uuid | no |
| opened_by | uuid | no |
| opened_at | timestamp with time zone | no |

## payment_pauses

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| kind | text | no |
| reason | text | no |
| paused_by | uuid | yes |
| paused_at | timestamp with time zone | no |
| resume_action_id | uuid | yes |
| resumed_by | uuid | yes |
| resume_approved_by | uuid | yes |
| resumed_at | timestamp with time zone | yes |

## payments

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| claim_id | uuid | no |
| tranche_no | integer | no |
| bank_account_version_id | uuid | no |
| amount_paise | bigint | no |
| mode | text | no |
| utr | text | no |
| paid_on | date | no |
| from_account | text | no |
| screenshot_document_id | uuid | yes |
| status | text | no |
| paid_by | uuid | no |
| recorded_at | timestamp with time zone | no |
| confirmed_via | text | yes |
| confirmed_by | uuid | yes |
| confirmed_at | timestamp with time zone | yes |
| statement_line_id | text | yes |
| payee_index | text | yes |
| returned_on | date | yes |
| returned_at | timestamp with time zone | yes |
| returned_by | uuid | yes |
| return_reason | text | yes |
| return_statement_line_id | text | yes |
| batch_id | uuid | yes |

## person_keys

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| wrapped_key | bytea | yes |
| key_version | integer | no |
| created_at | timestamp with time zone | no |
| destroyed_at | timestamp with time zone | yes |

## personal_data

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| field | text | no |
| ciphertext | text | no |
| lookup_hash | bytea | yes |
| updated_at | timestamp with time zone | no |

## persons

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| created_at | timestamp with time zone | no |

## post_checks

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| selected_at | timestamp with time zone | no |
| approver_person_id | uuid | yes |
| assigned_at | timestamp with time zone | yes |
| outcome | text | yes |
| note | text | yes |
| checked_by | uuid | yes |
| checked_role | text | yes |
| checked_at | timestamp with time zone | yes |
| recovery | text | yes |
| recovery_paise | bigint | yes |
| recovery_by | uuid | yes |
| recovery_at | timestamp with time zone | yes |

## rate_events

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| key | text | no |
| at | timestamp with time zone | no |

## recurring_claims

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| student_person_id | uuid | no |
| category_id | uuid | no |
| first_claim_id | uuid | no |
| amount_paise | bigint | no |
| until | timestamp with time zone | no |
| last_confirmed_month | text | no |
| last_claim_id | uuid | no |
| status | text | no |
| stop_reason | text | yes |
| started_at | timestamp with time zone | no |
| stopped_at | timestamp with time zone | yes |

## reference_counters

| Column | Type | Empty allowed |
|---|---|---|
| kind | text | no |
| year | integer | no |
| last_value | integer | no |

## refunds

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| donation_id | uuid | no |
| amount_paise | bigint | no |
| reason | text | no |
| status | text | no |
| requested_by | uuid | no |
| approved_by | uuid | yes |
| action_id | uuid | yes |
| approved_at | timestamp with time zone | no |
| utr | text | yes |
| mode | text | yes |
| paid_on | date | yes |
| paid_by | uuid | yes |
| paid_at | timestamp with time zone | yes |
| statement_line_id | text | yes |

## roll_list_batches

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| uploaded_by | uuid | yes |
| created_at | timestamp with time zone | no |
| file_sha256 | text | no |
| file_enc | text | yes |
| status | text | no |
| summary | jsonb | no |
| confirmed_by | uuid | yes |
| confirmed_at | timestamp with time zone | yes |

## roll_list_entries

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| passing_year | integer | no |
| has_second_secret | boolean | no |
| has_mobile | boolean | no |
| first_batch | uuid | no |
| last_batch | uuid | no |
| updated_at | timestamp with time zone | no |

## rule_sets

| Column | Type | Empty allowed |
|---|---|---|
| version | integer | no |
| values | jsonb | no |
| created_by | uuid | yes |
| approved_by | uuid | yes |
| action_id | uuid | yes |
| reason | text | yes |
| created_at | timestamp with time zone | no |

## schema_migrations

| Column | Type | Empty allowed |
|---|---|---|
| name | text | no |
| applied_at | timestamp with time zone | no |

## sessions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| token_hash | text | no |
| created_at | timestamp with time zone | no |
| last_seen_at | timestamp with time zone | no |
| step_up_at | timestamp with time zone | yes |
| ip | text | yes |
| device | text | yes |
| revoked_at | timestamp with time zone | yes |

## staff_credentials

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| password_hash | text | no |
| totp_enabled_at | timestamp with time zone | yes |
| totp_last_step | bigint | yes |
| failed_attempts | integer | no |
| locked_until | timestamp with time zone | yes |
| last_login_at | timestamp with time zone | yes |
| updated_at | timestamp with time zone | no |

## staff_invites

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| token_hash | text | no |
| roles | ARRAY | no |
| invited_by | uuid | yes |
| expires_at | timestamp with time zone | no |
| accepted_at | timestamp with time zone | yes |
| created_at | timestamp with time zone | no |

## student_credentials

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| password_hash | text | no |
| failed_attempts | integer | no |
| locked_until | timestamp with time zone | yes |
| last_login_at | timestamp with time zone | yes |
| must_reset | boolean | no |

## student_deductions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| student_person_id | uuid | no |
| claim_id | uuid | no |
| amount_paise | bigint | no |
| reason | text | no |
| status | text | no |
| created_by | uuid | no |
| created_at | timestamp with time zone | no |

## student_flags

| Column | Type | Empty allowed |
|---|---|---|
| id | bigint | no |
| person_id | uuid | no |
| reason | text | no |
| claim_id | uuid | yes |
| created_at | timestamp with time zone | no |

## student_returns

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| student_person_id | uuid | no |
| claim_id | uuid | no |
| amount_paise | bigint | no |
| mode | text | no |
| utr | text | no |
| paid_on | date | no |
| reason | text | no |
| status | text | no |
| recorded_by | uuid | no |
| recorded_at | timestamp with time zone | no |
| confirmed_via | text | yes |
| confirmed_by | uuid | yes |
| confirmed_at | timestamp with time zone | yes |
| statement_line_id | text | yes |
| cancelled_by | uuid | yes |
| cancelled_at | timestamp with time zone | yes |
| cancel_reason | text | yes |

## student_signups

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| token_hash | text | no |
| person_id | uuid | no |
| password_hash | text | no |
| status | text | no |
| created_at | timestamp with time zone | no |
| expires_at | timestamp with time zone | no |

## students

| Column | Type | Empty allowed |
|---|---|---|
| person_id | uuid | no |
| passing_year | integer | no |
| status | text | no |
| source | text | no |
| activated_at | timestamp with time zone | no |
| erased_at | timestamp with time zone | yes |

## tickets

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| claim_id | uuid | no |
| student_person_id | uuid | no |
| kind | text | no |
| status | text | no |
| created_at | timestamp with time zone | no |
| due_at | timestamp with time zone | no |
| first_answered_at | timestamp with time zone | yes |
| closed_at | timestamp with time zone | yes |
| closed_by | uuid | yes |
| payment_id | uuid | yes |

## two_person_actions

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| kind | text | no |
| subject | text | yes |
| payload | jsonb | no |
| reason | text | yes |
| initiated_by | uuid | no |
| initiated_at | timestamp with time zone | no |
| expires_at | timestamp with time zone | no |
| status | text | no |
| decided_by | uuid | yes |
| decided_at | timestamp with time zone | yes |
| cancelled_at | timestamp with time zone | yes |

## users

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| role | USER-DEFINED | no |
| status | text | no |
| created_at | timestamp with time zone | no |

## wellbeing_requests

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| person_id | uuid | no |
| message_enc | text | no |
| contact_by | text | no |
| created_at | timestamp with time zone | no |
| status | text | no |
| handled_by | uuid | yes |
| handled_at | timestamp with time zone | yes |

## write_offs

| Column | Type | Empty allowed |
|---|---|---|
| id | uuid | no |
| ref | text | no |
| claim_id | uuid | no |
| amount_paise | bigint | no |
| reason | text | no |
| requested_by | uuid | no |
| approved_by | uuid | no |
| action_id | uuid | no |
| written_off_at | timestamp with time zone | no |

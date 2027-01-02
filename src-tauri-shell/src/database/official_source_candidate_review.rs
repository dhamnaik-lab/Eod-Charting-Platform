//! The commands that review another address of an official source.
use super::*;
use eod_plugin_india_ca::database::official_source_candidate_validation::*;
use eod_plugin_india_ca::database::official_source_health::*;
use eod_plugin_india_ca::database::official_source_version_history::*;
use eod_plugin_india_ca::official_source_candidate_review::*;
use eod_plugin_india_ca::official_source_health::er1_health_result_is_healthy;
use tauri::AppHandle;

pub use eod_plugin_india_ca::database::official_source_candidate_review::*;

#[tauri::command]
pub async fn find_official_source_replacement_candidates(
    app: AppHandle,
    input: FindOfficialSourceReplacementCandidatesInput,
) -> AppResult<OfficialSourceReplacementCandidatesResult> {
    validate_er4_recovery_trigger(&input.trigger_category)?;
    let er1_source_id = er1_source_for_er4_source_key(&input.source_key)?;
    let source_key = input.source_key.clone();
    let trigger_category = input.trigger_category.clone();

    let snapshot = with_active_connection(&app, |connection| {
        let authority = read_official_source_configuration_authority(connection)?;
        let base = read_er4_current_source_authority(connection, &source_key)?;
        if !base.candidate_promotion_eligible || base.exchange != "NSE" {
            return Err(format!(
                "ER4_SOURCE_NOT_CANDIDATE_ELIGIBLE: '{}'.",
                base.source_key
            ));
        }
        let landing_page = landing_page_for_source(&source_key, &authority)?.to_string();
        Ok((authority, base, landing_page))
    })?
    .ok_or_else(|| "Open a database before finding replacement candidates.".to_string())?;

    let (authority, base, landing_page_url) = snapshot;
    let configured_url = base.current_url.clone();
    let er1_source_id = er1_source_id.to_string();

    let report = tauri::async_runtime::spawn_blocking(move || {
        validate_nse_candidate_recovery(&Er3bRecoveryRequest {
            er1_source_id: &er1_source_id,
            trigger_category: &trigger_category,
            configured_url: &configured_url,
            landing_page_url: &landing_page_url,
        })
    })
    .await
    .map_err(|error| error.to_string())??;

    build_replacement_candidates_result(authority, &base, report)
}

#[tauri::command]
pub async fn promote_official_source_candidate_reviewed(
    app: AppHandle,
    input: PromoteOfficialSourceCandidateReviewedInput,
) -> AppResult<OfficialSourcePromotionResult> {
    validate_er4_candidate_review_plan_integrity(&input.review)?;
    if !input.review.promotable || input.review.classification != ER3B_CLASS_VALIDATED {
        return Err("ER4_PROMOTION_NOT_ELIGIBLE".to_string());
    }

    let source_key = input.review.source_key.clone();
    let preflight = with_active_connection(&app, |connection| {
        let authority = read_official_source_configuration_authority(connection)?;
        let current = read_er4_current_source_authority(connection, &source_key)?;
        verify_er4_review_base(
            input.review.base_version_id,
            input.review.base_revision,
            &input.review.current_url,
            &current,
        )?;
        let landing = landing_page_for_source(&source_key, &authority)?.to_string();
        Ok(landing)
    })?
    .ok_or_else(|| "Open a database before promoting source candidates.".to_string())?;

    let review_for_network = input.review.clone();
    let fresh = tauri::async_runtime::spawn_blocking(move || {
        revalidate_nse_candidate_for_er4(
            &review_for_network.source_id,
            &review_for_network.source_role,
            &review_for_network.current_url,
            &preflight,
            &review_for_network.candidate_url,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    let revalidation = validate_promotion_revalidation(&input.review, &fresh)?;

    let operator_note = input.operator_note.clone();
    let review = input.review.clone();
    let committed = with_active_connection(&app, |connection| {
        promote_official_source_candidate_internal(
            connection,
            &review,
            &revalidation,
            operator_note.as_deref(),
            None,
        )
    })?
    .ok_or_else(|| "Open a database before promoting source candidates.".to_string())?;

    let health_urls = committed.authority.urls.clone();
    let health_result = tauri::async_runtime::spawn_blocking(move || {
        assess_official_source_health_for_urls(&health_urls)
    })
    .await
    .map_err(|error| error.to_string())?;

    let affected_er1_source = er1_source_for_er4_source_key(&source_key)?;
    let (result_status, post_health_report, report_json) = match health_result {
        Ok(report) => {
            let healthy = report
                .results
                .iter()
                .find(|result| result.source_id == affected_er1_source)
                .map(er1_health_result_is_healthy)
                .unwrap_or(false);
            let status = if healthy {
                "PROMOTED_HEALTHY"
            } else {
                "PROMOTED_HEALTH_CHECK_FAILED"
            };
            let json = serde_json::to_string(&report).map_err(|error| error.to_string())?;
            (status.to_string(), Some(report), Some(json))
        }
        Err(_) => ("PROMOTED_HEALTH_CHECK_FAILED".to_string(), None, None),
    };

    with_active_connection(&app, |connection| {
        update_review_event_post_health_internal(
            connection,
            committed.review_event_id,
            &committed.authority.configuration_fingerprint,
            report_json.as_deref(),
            &result_status,
        )
    })?
    .ok_or_else(|| "Open a database before recording post-promotion health.".to_string())?;

    Ok(OfficialSourcePromotionResult {
        result_status,
        result_version_id: committed.result_version_id,
        authority: committed.authority,
        post_health_report,
    })
}

#[tauri::command]
pub async fn create_official_source_rollback_review(
    app: AppHandle,
    input: CreateOfficialSourceRollbackReviewInput,
) -> AppResult<OfficialSourceRollbackReview> {
    let source_key = input.source_key.clone();
    let target_version_id = input.target_version_id;
    let preflight = with_active_connection(&app, |connection| {
        let authority = read_official_source_configuration_authority(connection)?;
        let current = read_er4_current_source_authority(connection, &source_key)?;
        if current.exchange != "NSE" || !current.candidate_promotion_eligible {
            return Err("ER4_ROLLBACK_NOT_ELIGIBLE".to_string());
        }
        if current.current_version_id == target_version_id {
            return Err("ER4_ROLLBACK_TARGET_IS_CURRENT".to_string());
        }
        let target =
            read_official_source_version_for_rollback(connection, &source_key, target_version_id)?;
        if target.source_id != current.source_id || target.source_role != current.source_role {
            return Err("ER4_ROLLBACK_TARGET_SOURCE_MISMATCH".to_string());
        }
        let landing = landing_page_for_source(&source_key, &authority)?.to_string();
        Ok((current, target, landing))
    })?
    .ok_or_else(|| "Open a database before reviewing source rollback.".to_string())?;

    let (current, target, landing_page_url) = preflight;
    let source_id = current
        .source_id
        .as_deref()
        .ok_or_else(|| "ER4_ROLLBACK_NOT_ELIGIBLE".to_string())?;
    let source_role = current
        .source_role
        .as_deref()
        .ok_or_else(|| "ER4_ROLLBACK_NOT_ELIGIBLE".to_string())?;
    let configured_url = current.current_url.clone();
    let target_url = target.url.clone();
    let source_id_owned = source_id.to_string();
    let source_role_owned = source_role.to_string();
    let fresh = tauri::async_runtime::spawn_blocking(move || {
        revalidate_nse_candidate_for_er4(
            &source_id_owned,
            &source_role_owned,
            &configured_url,
            &landing_page_url,
            &target_url,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    if fresh.classification != ER3B_CLASS_VALIDATED || fresh.content_sha256.is_none() {
        return Err("ER4_ROLLBACK_TARGET_REVALIDATION_FAILED".to_string());
    }
    let target_validation_sha256 =
        compute_rollback_target_validation_sha256(&source_key, &current.current_url, &fresh)?;
    let rollback_fingerprint = compute_er4_rollback_fingerprint(
        &source_key,
        current.current_version_id,
        current.revision,
        &current.current_url,
        target.version_id,
        &target.url,
        &target_validation_sha256,
    )?;

    Ok(OfficialSourceRollbackReview {
        schema_version: ER4_REVIEW_SCHEMA_VERSION,
        source_key,
        current_version_id: current.current_version_id,
        current_revision: current.revision,
        current_url: current.current_url,
        target_version_id: target.version_id,
        target_url: target.url,
        target_validation_sha256,
        rollback_fingerprint,
    })
}

#[tauri::command]
pub async fn apply_official_source_rollback_reviewed(
    app: AppHandle,
    input: ApplyOfficialSourceRollbackReviewedInput,
) -> AppResult<OfficialSourceRollbackResult> {
    validate_official_source_rollback_review_integrity(&input.review)?;
    let source_key = input.review.source_key.clone();
    let preflight = with_active_connection(&app, |connection| {
        let authority = read_official_source_configuration_authority(connection)?;
        let current = read_er4_current_source_authority(connection, &source_key)?;
        verify_er4_review_base(
            input.review.current_version_id,
            input.review.current_revision,
            &input.review.current_url,
            &current,
        )?;
        let target = read_official_source_version_for_rollback(
            connection,
            &source_key,
            input.review.target_version_id,
        )?;
        if target.url != input.review.target_url
            || target.source_id != current.source_id
            || target.source_role != current.source_role
        {
            return Err("ER4_ROLLBACK_TARGET_CHANGED".to_string());
        }
        let landing = landing_page_for_source(&source_key, &authority)?.to_string();
        Ok((current, landing))
    })?
    .ok_or_else(|| "Open a database before applying source rollback.".to_string())?;

    let (current, landing_page_url) = preflight;
    let source_id = current
        .source_id
        .clone()
        .ok_or_else(|| "ER4_ROLLBACK_NOT_ELIGIBLE".to_string())?;
    let source_role = current
        .source_role
        .clone()
        .ok_or_else(|| "ER4_ROLLBACK_NOT_ELIGIBLE".to_string())?;
    let configured_url = current.current_url.clone();
    let target_url = input.review.target_url.clone();
    let fresh = tauri::async_runtime::spawn_blocking(move || {
        revalidate_nse_candidate_for_er4(
            &source_id,
            &source_role,
            &configured_url,
            &landing_page_url,
            &target_url,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    if fresh.classification != ER3B_CLASS_VALIDATED {
        return Err("ER4_ROLLBACK_TARGET_REVALIDATION_FAILED".to_string());
    }
    let target_validation_sha256 =
        compute_rollback_target_validation_sha256(&source_key, &input.review.current_url, &fresh)?;
    if target_validation_sha256 != input.review.target_validation_sha256 {
        return Err("ER4_REVALIDATION_MISMATCH".to_string());
    }
    let target_content_sha256 = fresh
        .content_sha256
        .clone()
        .ok_or_else(|| "ER4_REVALIDATION_MISMATCH".to_string())?;
    let evidence = RollbackRevalidationEvidence {
        target_content_sha256,
        target_validation_sha256,
    };

    let review = input.review.clone();
    let operator_note = input.operator_note.clone();
    let committed = with_active_connection(&app, |connection| {
        apply_official_source_rollback_internal(
            connection,
            &review,
            &evidence,
            operator_note.as_deref(),
            None,
        )
    })?
    .ok_or_else(|| "Open a database before applying source rollback.".to_string())?;

    let health_urls = committed.authority.urls.clone();
    let health_result = tauri::async_runtime::spawn_blocking(move || {
        assess_official_source_health_for_urls(&health_urls)
    })
    .await
    .map_err(|error| error.to_string())?;
    let affected_er1_source = er1_source_for_er4_source_key(&source_key)?;
    let (result_status, post_health_report, report_json) = match health_result {
        Ok(report) => {
            let healthy = report
                .results
                .iter()
                .find(|result| result.source_id == affected_er1_source)
                .map(er1_health_result_is_healthy)
                .unwrap_or(false);
            let status = if healthy {
                "ROLLBACK_HEALTHY"
            } else {
                "ROLLBACK_HEALTH_CHECK_FAILED"
            };
            let json = serde_json::to_string(&report).map_err(|error| error.to_string())?;
            (status.to_string(), Some(report), Some(json))
        }
        Err(_) => ("ROLLBACK_HEALTH_CHECK_FAILED".to_string(), None, None),
    };

    with_active_connection(&app, |connection| {
        update_review_event_post_health_internal(
            connection,
            committed.review_event_id,
            &committed.authority.configuration_fingerprint,
            report_json.as_deref(),
            &result_status,
        )
    })?
    .ok_or_else(|| "Open a database before recording post-rollback health.".to_string())?;

    Ok(OfficialSourceRollbackResult {
        result_status,
        result_version_id: committed.result_version_id,
        authority: committed.authority,
        post_health_report,
    })
}

#[tauri::command]
pub async fn retry_official_source_post_health(
    app: AppHandle,
    input: RetryOfficialSourcePostHealthInput,
) -> AppResult<OfficialSourcePostHealthResult> {
    let source_key = input.source_key.clone();
    let context = with_active_connection(&app, |connection| {
        read_post_health_retry_context(connection, &source_key, input.result_version_id)
    })?
    .ok_or_else(|| "Open a database before retrying source health.".to_string())?;

    let health_urls = context.authority.urls.clone();
    let health_result = tauri::async_runtime::spawn_blocking(move || {
        assess_official_source_health_for_urls(&health_urls)
    })
    .await
    .map_err(|error| error.to_string())?;
    let affected_er1_source = er1_source_for_er4_source_key(&source_key)?;
    let healthy = health_result
        .as_ref()
        .ok()
        .and_then(|report| {
            report
                .results
                .iter()
                .find(|result| result.source_id == affected_er1_source)
        })
        .map(er1_health_result_is_healthy)
        .unwrap_or(false);
    let result_status = match context.decision.as_str() {
        "APPROVE_PROMOTION" => {
            if healthy {
                "PROMOTED_HEALTHY"
            } else {
                "PROMOTED_HEALTH_CHECK_FAILED"
            }
        }
        "ROLLBACK_APPROVED" => {
            if healthy {
                "ROLLBACK_HEALTHY"
            } else {
                "ROLLBACK_HEALTH_CHECK_FAILED"
            }
        }
        _ => return Err("ER4_POST_HEALTH_RETRY_NOT_ALLOWED".to_string()),
    }
    .to_string();
    let report_json = match health_result.as_ref() {
        Ok(report) => Some(serde_json::to_string(report).map_err(|error| error.to_string())?),
        Err(_) => None,
    };

    with_active_connection(&app, |connection| {
        let refreshed =
            read_post_health_retry_context(connection, &source_key, context.result_version_id)?;
        if refreshed.authority.configuration_fingerprint
            != context.authority.configuration_fingerprint
            || refreshed.review_event_id != context.review_event_id
        {
            return Err("ER4_STALE_REJECTED".to_string());
        }
        update_review_event_post_health_internal(
            connection,
            context.review_event_id,
            &context.authority.configuration_fingerprint,
            report_json.as_deref(),
            &result_status,
        )
    })?
    .ok_or_else(|| "Open a database before recording retried source health.".to_string())?;

    Ok(OfficialSourcePostHealthResult {
        result_status,
        result_version_id: context.result_version_id,
        post_health_report: health_result.ok(),
    })
}

#[tauri::command]
pub async fn record_official_source_candidate_decision(
    app: AppHandle,
    input: RecordOfficialSourceCandidateDecisionInput,
) -> AppResult<OfficialSourceCandidateDecisionResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        record_official_source_candidate_decision_blocking(app, input)
    })
    .await
}

pub(crate) fn record_official_source_candidate_decision_blocking(
    app: AppHandle,
    input: RecordOfficialSourceCandidateDecisionInput,
) -> AppResult<OfficialSourceCandidateDecisionResult> {
    let decision = input.decision.as_str().to_string();
    let note = input.operator_note.clone();
    with_active_connection(&app, |connection| {
        record_candidate_decision_internal(connection, &input.review, &decision, note.as_deref())?;
        Ok(OfficialSourceCandidateDecisionResult { success: true })
    })?
    .ok_or_else(|| "Open a database before recording source candidate decisions.".to_string())
}

#[tauri::command]
pub async fn list_official_source_history(
    app: AppHandle,
    input: ListOfficialSourceHistoryInput,
) -> AppResult<Vec<OfficialSourceHistoryEntry>> {
    crate::ui_thread::run_off_main_thread(move || list_official_source_history_blocking(app, input))
        .await
}

pub(crate) fn list_official_source_history_blocking(
    app: AppHandle,
    input: ListOfficialSourceHistoryInput,
) -> AppResult<Vec<OfficialSourceHistoryEntry>> {
    with_active_connection(&app, |connection| {
        list_official_source_history_internal(connection, &input.source_key)
    })?
    .ok_or_else(|| "Open a database before reading official source history.".to_string())
}

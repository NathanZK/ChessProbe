package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.dto.ErrorResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.OnDemandAnalysisService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/** Analyses one position on request, so it can be practised. */
@RestController
@RequestMapping("/api/positions")
class PositionAnalysisController(
    private val analysisService: OnDemandAnalysisService,
    private val accountOwnershipService: AccountOwnershipService,
) {
    /**
     * Analyses [positionId] and returns 204 once its analysis is stored, which may take as long as the engine search.
     * Requires the CSRF header.
     *
     * Account selection and its errors are those of [PreparationController.getPreparation]. 404 `NOT_FOUND` when the
     * position is unknown or the account never reached it; 429 `CAPACITY_EXCEEDED` with `Retry-After: 5` when no engine
     * capacity is free; 500 when the engine fails.
     */
    @PostMapping("/{positionId}/analysis")
    fun analyzePosition(
        @PathVariable positionId: UUID,
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @RequestParam(defaultValue = "CHESS_COM") platform: Platform,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<ErrorResponse> =
        if (analysisService.analyze(positionId, resolveAccount(accountId, username, platform, principal).id)) {
            ResponseEntity.noContent().build()
        } else {
            ResponseEntity
                .status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, "5")
                .body(ErrorResponse(error = "CAPACITY_EXCEEDED", details = listOf("The engine is busy; try again shortly")))
        }

    private fun resolveAccount(
        accountId: UUID?,
        username: String?,
        platform: Platform,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount =
        if (principal != null) {
            if (!username.isNullOrBlank()) {
                throw AccountSelectionRequiredException("An accountId is required for authenticated private data")
            }
            if (accountId == null) throw IllegalArgumentException("Either accountId or username must be provided")
            accountOwnershipService.resolvePrivateRead(accountId, principal)
        } else {
            if (accountId != null) throw UnauthenticatedException("Authentication required to access account by accountId")
            if (username.isNullOrBlank()) throw IllegalArgumentException("Either accountId or username must be provided")
            accountOwnershipService.resolvePrivateRead(platform, username, null)
        }
}

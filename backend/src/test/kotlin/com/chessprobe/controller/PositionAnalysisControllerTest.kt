package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.service.AccountNotFoundException
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.OnDemandAnalysisService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import org.junit.jupiter.api.Test
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.util.UUID

class PositionAnalysisControllerTest {
    private val analysisService: OnDemandAnalysisService = mock()
    private val accountOwnershipService: AccountOwnershipService = mock()
    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "testuser")
    private val principal = AuthenticatedPrincipal(UUID.randomUUID(), devPrincipal = false)
    private val positionId = UUID.randomUUID()

    private val mockMvc =
        MockMvcBuilders
            .standaloneSetup(PositionAnalysisController(analysisService, accountOwnershipService))
            .setControllerAdvice(GlobalExceptionHandler())
            .setMessageConverters(MappingJackson2HttpMessageConverter(jacksonObjectMapper().findAndRegisterModules()))
            .build()

    private fun request() = post("/api/positions/$positionId/analysis")

    private fun signedIn() =
        request()
            .requestAttr(SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, principal)
            .param("accountId", account.id.toString())

    private fun owned() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(account.id), eq(principal))).thenReturn(account)
    }

    @Test
    fun `a signed-in owner gets no content once analysed`() {
        owned()
        whenever(analysisService.analyze(positionId, account.id)).thenReturn(true)

        mockMvc.perform(signedIn()).andExpect(status().isNoContent)
    }

    @Test
    fun `a guest selects the account by username`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull())).thenReturn(account)
        whenever(analysisService.analyze(positionId, account.id)).thenReturn(true)

        mockMvc.perform(request().param("username", "testuser")).andExpect(status().isNoContent)
    }

    @Test
    fun `no free engine capacity asks the caller to retry`() {
        owned()
        whenever(analysisService.analyze(positionId, account.id)).thenReturn(false)

        mockMvc
            .perform(signedIn())
            .andExpect(status().isTooManyRequests)
            .andExpect(header().string("Retry-After", "5"))
            .andExpect(jsonPath("$.error").value("CAPACITY_EXCEEDED"))
    }

    @Test
    fun `a position the account never reached is not found`() {
        owned()
        whenever(analysisService.analyze(positionId, account.id)).thenThrow(NoSuchElementException("Position not found"))

        mockMvc.perform(signedIn()).andExpect(status().isNotFound).andExpect(jsonPath("$.error").value("NOT_FOUND"))
    }

    @Test
    fun `an account the user is not connected to is forbidden`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(account.id), eq(principal))).thenThrow(ForbiddenAccountException())

        mockMvc.perform(signedIn()).andExpect(status().isForbidden)
    }

    @Test
    fun `an unknown account is not found`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(account.id), eq(principal))).thenThrow(AccountNotFoundException("nope"))

        mockMvc.perform(signedIn()).andExpect(status().isNotFound)
    }

    @Test
    fun `a wrong or missing account selector is rejected`() {
        mockMvc.perform(request().param("accountId", account.id.toString())).andExpect(status().isUnauthorized)
        mockMvc.perform(signedIn().param("username", "testuser")).andExpect(status().isBadRequest)
        mockMvc.perform(request()).andExpect(status().isBadRequest)
    }
}

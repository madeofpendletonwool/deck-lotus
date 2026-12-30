package com.collinpendleton.decklotus

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.collinpendleton.decklotus.data.Account
import com.collinpendleton.decklotus.data.ApiException
import com.collinpendleton.decklotus.data.CertificateChangedException
import com.collinpendleton.decklotus.data.Change
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.io.IOException
import javax.net.ssl.SSLHandshakeException

data class LoginState(val busy: Boolean = false, val error: String? = null)

/** Who's signed in, and the sign-in form. */
class AppViewModel(app: Application) : AndroidViewModel(app) {
    private val deps = app as DeckLotusApp

    private val _account = MutableStateFlow(deps.auth.account)
    val account: StateFlow<Account?> = _account.asStateFlow()

    private val _login = MutableStateFlow(LoginState())
    val login: StateFlow<LoginState> = _login.asStateFlow()

    val lastServer get() = deps.auth.lastServer
    val lastUsername get() = deps.auth.lastUsername
    val lastAllowSelfSigned get() = deps.auth.lastAllowSelfSigned

    init {
        // A refresh token that stopped working (expired, server secret changed).
        viewModelScope.launch {
            deps.api.signedOut.collect {
                deps.changes.emit(Change.Session)
                _account.value = null
                _login.value = LoginState(error = "Your session ended. Sign in again.")
            }
        }
    }

    fun signIn(server: String, username: String, password: String, allowSelfSigned: Boolean = false) {
        if (username.isBlank() || password.isEmpty()) {
            _login.value = LoginState(error = "Enter your username and password.")
            return
        }
        _login.value = LoginState(busy = true)
        viewModelScope.launch {
            try {
                val account = deps.api.login(server, username, password, allowSelfSigned)
                deps.changes.emit(Change.Session)
                _account.value = account
                _login.value = LoginState()
            } catch (e: ApiException) {
                _login.value = LoginState(
                    error = when (e.code) {
                        401 -> "Wrong username or password."
                        0 -> e.message
                        404 -> "No Deck Lotus server at that address."
                        else -> e.message ?: "Sign-in failed (${e.code})."
                    },
                )
            } catch (e: SSLHandshakeException) {
                if (generateSequence<Throwable>(e) { it.cause }.any { it is CertificateChangedException }) {
                    _login.value = LoginState(error = "This server's certificate isn't the one it had before. If you replaced it, untick and tick \"Trust this server's certificate\", then sign in again. If you didn't, someone may be in between.")
                    return@launch
                }
                _login.value = LoginState(error = "The server's certificate isn't trusted (self-signed?). Turn on \"Trust this server's certificate\" and try again.")
            } catch (e: IOException) {
                // Include the reason (no route, refused, TLS, timeout): it's what tells you which.
                _login.value = LoginState(error = "Can't reach that server. Check the address and your connection. (${e.message ?: e.javaClass.simpleName})")
            } catch (e: Exception) {
                // e.g. the address answered with a web page instead of JSON.
                _login.value = LoginState(error = "That address didn't answer like a Deck Lotus server.")
            }
        }
    }

    /**
     * Follow a price source changed on the website. Everything loaded so far is in the old one, saved
     * copies included, so it's dropped and the screens start over.
     */
    fun checkPriceSource() {
        val before = deps.auth.account ?: return
        viewModelScope.launch {
            val source = try {
                deps.api.priceSource()
            } catch (_: IOException) {
                return@launch // Offline: keep the last known one
            }
            val now = deps.auth.account ?: return@launch
            if (now.username != before.username || now.serverUrl != before.serverUrl || now.priceSource == source.id) return@launch
            deps.auth.updatePriceSource(source.id)
            deps.cache.clear()
            deps.changes.emit(Change.Session)
            _account.value = deps.auth.account
        }
    }

    /** The box was unticked: the certificate remembered so far no longer counts. */
    fun forgetCertificate() { deps.auth.pin = null }

    fun signOut() {
        deps.api.logout()
        deps.changes.emit(Change.Session)
        _account.value = null
    }
}

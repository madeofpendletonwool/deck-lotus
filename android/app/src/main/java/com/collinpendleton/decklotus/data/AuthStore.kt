package com.collinpendleton.decklotus.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class Account(
    val serverUrl: String,
    val username: String,
    val accessToken: String,
    val refreshToken: String,
    /** Self-hosted servers often use a self-signed certificate; then the first one seen is remembered. */
    val allowSelfSigned: Boolean = false,
    /** Where this account's prices come from ([PriceSource.id]). */
    val priceSource: String = PriceSource.MARKET.id,
)

/**
 * Where the signed-in account lives. Tokens are encrypted with an AES key
 * that never leaves the Android Keystore, so a copy of the app's files
 * isn't a copy of the login.
 */
class AuthStore(context: Context) {
    private val prefs = context.getSharedPreferences("auth", Context.MODE_PRIVATE)

    @Volatile private var cached: Account? = load()
        set(value) {
            field = value
            PriceSource.current = PriceSource.of(value?.priceSource)
        }

    init {
        PriceSource.current = PriceSource.of(cached?.priceSource)
    }

    val account: Account? get() = cached

    /** Kept after sign-out so the login form is pre-filled. */
    val lastServer: String get() = prefs.getString(KEY_SERVER, null) ?: DEFAULT_SERVER
    val lastUsername: String get() = prefs.getString(KEY_USER, null).orEmpty()
    val lastAllowSelfSigned: Boolean get() = prefs.getBoolean(KEY_ALLOW_SELF_SIGNED, false)

    /**
     * Whether a certificate the phone doesn't know is accepted ([pin]). Applies to requests started
     * after it changes, and is kept so a restart remembers the choice.
     */
    @Volatile var allowSelfSigned: Boolean = lastAllowSelfSigned
        private set

    /** SHA-256 of the one certificate accepted for [KEY_PIN_SERVER], once it has been seen. */
    @Volatile private var pinned: String? = prefs.getString(KEY_PIN, null)
    var pin: String?
        get() = pinned
        set(value) {
            pinned = value
            prefs.edit().putString(KEY_PIN, value).apply()
        }

    /** Whether to accept [server]'s own certificate. Another server, or turning it off, forgets the last one. */
    fun trustFor(server: String, allow: Boolean) {
        if (!allow || prefs.getString(KEY_PIN_SERVER, null) != server) pin = null
        prefs.edit().putString(KEY_PIN_SERVER, server).putBoolean(KEY_ALLOW_SELF_SIGNED, allow).apply()
        allowSelfSigned = allow
    }

    fun save(a: Account) {
        prefs.edit()
            .putString(KEY_SERVER, a.serverUrl)
            .putString(KEY_USER, a.username)
            .putString(KEY_ACCESS, encrypt(a.accessToken))
            .putString(KEY_REFRESH, encrypt(a.refreshToken))
            .putString(KEY_PRICE_SOURCE, a.priceSource)
            .apply()
        cached = a
    }

    fun updateTokens(access: String, refresh: String) {
        val a = cached ?: return
        save(a.copy(accessToken = access, refreshToken = refresh))
    }

    fun updatePriceSource(id: String) {
        val a = cached ?: return
        prefs.edit().putString(KEY_PRICE_SOURCE, id).apply()
        cached = a.copy(priceSource = id)
    }

    /** A folder name for the signed-in account, for what belongs to it alone. */
    val owner: String? get() = cached?.let { cacheDirName(it.serverUrl, it.username) }

    fun clear() {
        prefs.edit().remove(KEY_ACCESS).remove(KEY_REFRESH).apply()
        cached = null
    }

    private fun load(): Account? = try {
        val server = prefs.getString(KEY_SERVER, null)
        val user = prefs.getString(KEY_USER, null)
        val access = prefs.getString(KEY_ACCESS, null)?.let(::decrypt)
        val refresh = prefs.getString(KEY_REFRESH, null)?.let(::decrypt)
        if (server != null && user != null && access != null && refresh != null)
            Account(server, user, access, refresh, prefs.getBoolean(KEY_ALLOW_SELF_SIGNED, false), PriceSource.of(prefs.getString(KEY_PRICE_SOURCE, null)).id)
        else null
    } catch (_: Exception) {
        // Key lost (e.g. restored onto a new phone): sign in again.
        null
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return gen.generateKey()
    }

    private fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val out = c.iv + c.doFinal(plain.toByteArray())
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun decrypt(stored: String): String {
        val raw = Base64.decode(stored, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12))
        return String(c.doFinal(raw, 12, raw.size - 12))
    }

    companion object {
        const val DEFAULT_SERVER = ""
        private const val KEY_ALIAS = "deck-lotus-auth"
        private const val KEY_SERVER = "server"
        private const val KEY_USER = "username"
        private const val KEY_ACCESS = "access"
        private const val KEY_REFRESH = "refresh"
        private const val KEY_ALLOW_SELF_SIGNED = "allowSelfSigned"
        private const val KEY_PRICE_SOURCE = "priceSource"
        private const val KEY_PIN = "pin"
        private const val KEY_PIN_SERVER = "pinServer"
    }
}

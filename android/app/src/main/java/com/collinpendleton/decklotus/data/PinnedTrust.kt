package com.collinpendleton.decklotus.data

import okhttp3.internal.tls.OkHostnameVerifier
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLSession
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/** The server's certificate isn't the one that was trusted on the first connection. */
class CertificateChangedException : CertificateException("The server's certificate has changed")

/**
 * Trust for a server with its own (self-signed) certificate: the certificate seen on the first
 * connection is remembered, and from then on only that one, or one the phone trusts anyway, is
 * accepted. Someone in between later on has neither.
 */
class PinnedTrust(
    /** The remembered certificate's SHA-256, or null before the first connection. */
    private val pin: () -> String?,
    private val remember: (String) -> Unit,
    private val system: X509TrustManager = systemTrust(),
) : X509TrustManager, HostnameVerifier {
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = fingerprint(chain.first())
        if (leaf == pin()) return
        try {
            system.checkServerTrusted(chain, authType)
        } catch (e: CertificateException) {
            if (pin() != null) throw CertificateChangedException()
            remember(leaf)
        }
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = system.checkClientTrusted(chain, authType)
    override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers

    /** Self-signed certificates rarely name the address you type; the remembered one doesn't have to. */
    override fun verify(hostname: String, session: SSLSession): Boolean {
        val leaf = runCatching { session.peerCertificates.firstOrNull() as? X509Certificate }.getOrNull()
        return (leaf != null && fingerprint(leaf) == pin()) || OkHostnameVerifier.verify(hostname, session)
    }

    companion object {
        fun fingerprint(cert: X509Certificate): String =
            MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02x".format(it) }

        fun systemTrust(): X509TrustManager =
            TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
                .apply { init(null as KeyStore?) }
                .trustManagers.filterIsInstance<X509TrustManager>().first()
    }
}

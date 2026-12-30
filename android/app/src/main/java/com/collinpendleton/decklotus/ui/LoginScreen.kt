package com.collinpendleton.decklotus.ui

import androidx.compose.foundation.shape.RoundedCornerShape

import androidx.compose.ui.draw.clip

import androidx.compose.ui.draw.shadow

import androidx.compose.ui.geometry.Offset

import androidx.compose.ui.graphics.Color

import androidx.compose.ui.graphics.Brush

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.LoginState
import com.collinpendleton.decklotus.R

@Composable
fun LoginScreen(
    state: LoginState,
    initialServer: String,
    initialUsername: String,
    initialAllowSelfSigned: Boolean,
    onSignIn: (server: String, username: String, password: String, allowSelfSigned: Boolean) -> Unit,
    onForgetCertificate: () -> Unit,
) {
    var server by rememberSaveable { mutableStateOf(initialServer) }
    var username by rememberSaveable { mutableStateOf(initialUsername) }
    var allowSelfSigned by rememberSaveable { mutableStateOf(initialAllowSelfSigned) }
    var password by remember { mutableStateOf("") }
    val passwordFocus = remember { FocusRequester() }
    fun submit() { if (!state.busy) onSignIn(server, username, password, allowSelfSigned) }

    val glow = Lotus.goldSoft
    Column(
        Modifier.fillMaxSize().background(Lotus.bg)
            .background(Brush.radialGradient(listOf(glow, Color.Transparent), center = Offset(540f, 0f), radius = 1400f))
            .systemBarsPadding().imePadding()
            .verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Image(painterResource(R.mipmap.ic_launcher), null, Modifier.size(84.dp).shadow(24.dp, RoundedCornerShape(24.dp), ambientColor = Lotus.gold, spotColor = Lotus.gold).clip(RoundedCornerShape(24.dp)))
        Spacer(Modifier.height(20.dp))
        Text("Deck Lotus", color = Lotus.text, fontSize = 30.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp)
        Text("Sign in to your server", color = Lotus.text2, fontSize = 15.sp, modifier = Modifier.padding(top = 4.dp))
        Spacer(Modifier.height(32.dp))

        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(
                // Trust was given to the old address, not this one
                value = server, onValueChange = { if (it != server) allowSelfSigned = false; server = it },
                label = { Text("Server") }, placeholder = { Text("decks.example.com") }, singleLine = true, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                // Self-hosted servers on a home network are often plain http; allowed, but said out loud.
                supportingText = if (server.trim().startsWith("http://")) {
                    { Text("Not encrypted: your password is sent in the clear. Fine on your own network, not over the internet.", color = Lotus.gold) }
                } else null,
            )
            OutlinedTextField(
                value = username, onValueChange = { username = it },
                label = { Text("Username or email") }, singleLine = true, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                keyboardActions = KeyboardActions(onNext = { passwordFocus.requestFocus() }),
            )
            OutlinedTextField(
                value = password, onValueChange = { password = it },
                label = { Text("Password") }, singleLine = true, shape = RoundedCornerShape(16.dp),
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth().focusRequester(passwordFocus),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { submit() }),
            )
            // Self-hosted servers often use a self-signed certificate the phone doesn't trust.
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = allowSelfSigned, onCheckedChange = { allowSelfSigned = it; if (!it) onForgetCertificate() })
                Text("Trust this server's certificate (self-signed)", color = Lotus.text2, fontSize = 13.sp, modifier = Modifier.weight(1f))
            }
            if (allowSelfSigned && !server.trim().startsWith("http://")) {
                Text("The certificate it shows on this first connection is remembered, and any other is refused later. Do this on a network you trust.", color = Lotus.gold, fontSize = 13.sp)
            }
            state.error?.let { Text(it, color = Lotus.danger, fontSize = 14.sp) }
            Button(onClick = ::submit, enabled = !state.busy, modifier = Modifier.fillMaxWidth().padding(top = 4.dp).height(54.dp), shape = RoundedCornerShape(18.dp)) {
                if (state.busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                else Text("Sign in", fontSize = 16.sp)
            }
        }
    }
}

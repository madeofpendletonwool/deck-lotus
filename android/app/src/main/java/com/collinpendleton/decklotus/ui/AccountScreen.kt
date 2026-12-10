package com.collinpendleton.decklotus.ui

import androidx.compose.ui.text.style.TextOverflow

import androidx.compose.ui.text.style.TextAlign

import androidx.compose.ui.draw.clip

import androidx.compose.material3.HorizontalDivider

import androidx.compose.material3.Icon

import androidx.compose.foundation.layout.Box

import androidx.compose.foundation.shape.CircleShape

import androidx.compose.foundation.clickable

import androidx.compose.foundation.background
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.collinpendleton.decklotus.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.collinpendleton.decklotus.BuildConfig
import com.collinpendleton.decklotus.IndexStatus
import com.collinpendleton.decklotus.data.Account
import java.text.DateFormat
import java.util.Date

@Composable
fun AccountScreen(account: Account, index: IndexStatus, pendingUploads: Int, onSignOut: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    val deps = appDeps()
    val context = LocalContext.current
    val snacks = LocalSnacks.current
    val settings by deps.copies.settings.collectAsStateWithLifecycle()
    val theme by deps.themeMode.collectAsStateWithLifecycle()
    var settingsTry by remember { mutableIntStateOf(0) }
    LaunchedEffect(settingsTry) { deps.copies.loadSettings() }
    val scope = rememberCoroutineScope()
    fun track(condition: Boolean? = null, locations: Boolean? = null) {
        scope.launch {
            try {
                deps.copies.setTracking(condition, locations)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                snacks.show(e.userMessage("Couldn't change that"))
            }
        }
    }
    LotusScaffold(title = "Account") {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp)) {
            // Who's signed in, where
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Lotus.surface).padding(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(52.dp).clip(CircleShape).background(Lotus.goldSoft), Alignment.Center) {
                    Text(account.username.take(1).uppercase(), color = Lotus.gold, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
                }
                Column(Modifier.weight(1f).padding(start = 14.dp)) {
                    Text(account.username, color = Lotus.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(account.serverUrl.removePrefix("https://").removePrefix("http://"), color = Lotus.muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }

            GroupLabel("Appearance")
            Section {
                Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(LotusIcons.Theme, null, tint = Lotus.text2, modifier = Modifier.size(20.dp))
                    Text("Theme", color = Lotus.text, fontSize = 15.sp, modifier = Modifier.padding(start = 12.dp))
                }
                Segmented(
                    listOf(ThemeMode.SYSTEM to "Phone", ThemeMode.DARK to "Dark", ThemeMode.LIGHT to "Light"),
                    theme, { deps.themeMode.value = it }, Modifier.padding(top = 8.dp, bottom = 6.dp),
                )
            }

            GroupLabel("Collection")
            Section {
                val st = settings
                if (st == null) {
                    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Couldn't load these settings", color = Lotus.muted, fontSize = 14.sp, modifier = Modifier.weight(1f))
                        TextButton(onClick = { settingsTry++ }) { Text("Retry") }
                    }
                } else {
                    Toggle("Condition and language", "Each copy's condition (NM to Damaged) and language", st.trackCondition) { track(condition = it) }
                    HorizontalDivider(color = Lotus.border)
                    Toggle("Storage locations", "Which binder or box each copy is in, for pull lists", st.trackLocations) { track(locations = it) }
                }
            }

            GroupLabel("About")
            Section {
                val idx = when (index) {
                    is IndexStatus.Ready -> "%,d printings · %s".format(index.size, DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(index.builtAt)))
                    IndexStatus.Loading -> "Loading…"
                    IndexStatus.NotLoaded -> "Loads when you scan"
                    is IndexStatus.Missing -> "Missing"
                }
                Line("Card scanner data", idx)
                if (pendingUploads > 0) Line("Waiting to upload", "$pendingUploads cards")
                Line("App version", BuildConfig.VERSION_NAME)
            }

            Section(Modifier.padding(top = 16.dp)) {
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                        .clickable { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(account.serverUrl))) } }
                        .padding(vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(LotusIcons.Open, null, tint = Lotus.gold, modifier = Modifier.size(20.dp))
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Text("Open Deck Lotus in the browser", color = Lotus.text, fontSize = 15.sp)
                        Text("Price history, trades, cube events, importing files", color = Lotus.muted, fontSize = 12.sp)
                    }
                }
            }
            TextButton(onClick = { confirm = true }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
                Text("Sign out", color = Lotus.danger, fontSize = 15.sp)
            }
        }
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text("Sign out?") },
            text = {
                Text(
                    if (pendingUploads > 0) "$pendingUploads scanned cards haven't reached the server yet. They stay on this phone and upload after you sign back in."
                    else "Scans in progress stay on this phone.",
                )
            },
            confirmButton = { TextButton(onClick = { confirm = false; onSignOut() }) { Text("Sign out", color = Lotus.danger) } },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun GroupLabel(text: String) {
    Text(text, color = Lotus.text2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 4.dp, top = 22.dp, bottom = 8.dp))
}

@Composable
private fun Section(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Lotus.surface).padding(horizontal = 16.dp, vertical = 6.dp),
    ) { content() }
}

@Composable
private fun Toggle(label: String, hint: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!checked) }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(label, color = Lotus.text, fontSize = 15.sp)
            Text(hint, color = Lotus.muted, fontSize = 12.sp, lineHeight = 16.sp)
        }
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
private fun Line(label: String, value: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Lotus.text2, fontSize = 14.sp, modifier = Modifier.padding(end = 12.dp))
        Text(value, color = Lotus.text, fontSize = 14.sp, textAlign = TextAlign.End, modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

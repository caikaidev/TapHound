package dev.taphound.office

import android.content.Context
import android.view.Gravity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ScrollView
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import com.example.glassinput.BackdropSourceFrameLayout
import com.example.glassinput.DefaultEditTextAdapter
import com.example.glassinput.GlassBackdropSource
import com.example.glassinput.GlassInput
import com.example.glassinput.InputActionItem
import com.example.glassinput.InputActionRow
import com.example.glassinput.InputEditorAdapter
import com.example.glassinput.rememberGlassInputState
import java.util.function.Predicate

abstract class OfficeHost : ComponentActivity() {
    protected fun attachComposer(thread: ScrollView, onSend: Predicate<String>) {
        enableEdgeToEdge()
        val source = BackdropSourceFrameLayout(this)
        (thread.parent as ViewGroup).removeView(thread)
        source.addView(thread)
        source.setBackgroundColor(0xfff2f6fb.toInt())
        val bar = ComposeView(this)
        val root = FrameLayout(this)
        root.addView(source)
        root.addView(bar, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        setContentView(root)
        bar.setContent {
            val glass = rememberGlassInputState()
            val controller = glass.controller
            val editor = remember {
                val adapter = DefaultEditTextAdapter(hint = "输入消息，仅保存在本机")
                object : InputEditorAdapter<EditText> by adapter {
                    override fun createView(context: Context) = adapter.createView(context).apply {
                        id = R.id.chat_editor
                    }
                }
            }
            // Clip the scrollable viewport above the composer, including during IME changes.
            // A covered native button must never compete with a Compose action at the same point.
            val bottom = glass.bandHeightPx
            SideEffect {
                val params = thread.layoutParams as FrameLayout.LayoutParams
                if (params.bottomMargin != bottom) {
                    params.bottomMargin = bottom
                    thread.layoutParams = params
                }
            }
            val shortcuts = glass.shell.activePanelKey == "quick"
            BackHandler(enabled = glass.isBottomTrayActive || glass.shell.isExpanded) {
                controller.dismissAll()
            }
            MaterialTheme(colorScheme = lightColorScheme(primary = Color(0xff2053bf))) {
                GlassInput(
                    state = glass,
                    backdropSource = GlassBackdropSource.Native(source),
                    editorAdapter = editor,
                    expandedTitle = "本机消息",
                    footer = {
                        InputActionRow(listOf(
                            InputActionItem("quick", if (shortcuts) "收起短语" else "常用短语",
                                icon = if (shortcuts) Icons.Default.Close else Icons.Default.Add,
                                onClick = {
                                    if (shortcuts) controller.closePanel() else controller.openPanel("quick")
                                }),
                            InputActionItem("send", "本地发送", icon = Icons.AutoMirrored.Filled.Send,
                                label = "本地发送", prominent = true, enabled = glass.shell.hasText,
                                onClick = {
                                    val value = controller.takeText().trim()
                                    if (value.isNotEmpty()) {
                                        if (onSend.test(value)) controller.dismissAll()
                                        else controller.setText(value)
                                    }
                                }),
                        ))
                    },
                    panel = {
                        Column {
                            listOf("收到，谢谢", "稍后回复", "会议室见").forEach { phrase ->
                                TextButton(modifier = Modifier.fillMaxWidth(), onClick = {
                                    controller.insertText(phrase)
                                    controller.closePanel()
                                }) { Text(phrase) }
                            }
                        }
                    },
                )
            }
        }
    }
}

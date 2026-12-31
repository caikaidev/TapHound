package dev.taphound.office;

import android.app.Dialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.PopupWindow;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

/** One local conversation, a linked task and a draft. No contacts, accounts or network. */
public final class OfficeActivity extends OfficeHost {
    private static final int INK = 0xff192d42, MUTED = 0xff516578, BLUE = 0xff2053bf;
    private static final int WHITE = Color.WHITE, PAPER = 0xfff2f6fb, MINT = 0xffd8f5eb;
    private static final String ORIGINAL = "我们周五在一号会议室见。";
    private SharedPreferences store;
    private LinearLayout page;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        store = getSharedPreferences("workspace", MODE_PRIVATE);
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        if (!store.contains("member")) seed();
        home();
    }

    private int dp(int size) {
        return Math.round(size * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable surface(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private LinearLayout stack() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(16), dp(20), dp(16));
        return box;
    }

    private void add(LinearLayout parent, View child, int id, int gap) {
        if (id != 0) child.setId(id);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(gap);
        parent.addView(child, params);
    }

    private TextView label(LinearLayout parent, int id, String value, int size, int color) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextColor(color);
        text.setTextSize(size);
        if (size >= 20) text.setTypeface(Typeface.DEFAULT_BOLD);
        add(parent, text, id, 6);
        return text;
    }

    private void action(LinearLayout parent, int id, String title, int color, Runnable work) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(title);
        button.setTextColor(color == WHITE || color == MINT ? INK : WHITE);
        button.setTextSize(16);
        button.setMinHeight(dp(50));
        button.setStateListAnimator(null);
        button.setBackground(surface(color, 14));
        button.setOnClickListener(v -> work.run());
        add(parent, button, id, 12);
    }

    private LinearLayout card() {
        LinearLayout box = stack();
        box.setBackground(surface(WHITE, 20));
        add(page, box, 0, 16);
        return box;
    }

    private EditText input(int id, String hint) {
        EditText field = new EditText(this);
        field.setHint(hint);
        field.setHintTextColor(MUTED);
        field.setTextColor(INK);
        field.setTextSize(17);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        field.setSingleLine(true);
        field.setPadding(dp(16), dp(14), dp(16), dp(14));
        field.setBackground(surface(WHITE, 12));
        add(page, field, id, 10);
        return field;
    }

    private ScrollView screen(String title, String caption) {
        View old = getCurrentFocus();
        if (old != null) getSystemService(InputMethodManager.class)
            .hideSoftInputFromWindow(old.getWindowToken(), 0);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(PAPER);
        scroll.setFitsSystemWindows(true);
        page = stack();
        scroll.addView(page);
        setContentView(scroll);
        label(page, 0, "TAP HOUND    /    离线工作区", 12, BLUE).setLetterSpacing(0.08f);
        label(page, 0, title, 30, INK);
        label(page, 0, caption, 14, MUTED);
        return scroll;
    }

    private boolean commit(SharedPreferences.Editor editor) {
        if (editor.commit()) return true;
        Toast.makeText(this, "保存失败", Toast.LENGTH_SHORT).show();
        return false;
    }

    private void seed() {
        commit(store.edit().clear().putInt("member", 3).putString("message", ORIGINAL));
    }

    private void home() {
        screen("小组办公室", "本地演示数据   ·   无需登录");
        LinearLayout chat = card();
        label(chat, R.id.workspace, "设计小组", 21, INK);
        label(chat, 0, "林夏  U03   /   林夏  U04   /   我", 14, MUTED);
        action(chat, R.id.open_thread, "进入群聊", BLUE, this::thread);
        LinearLayout mail = card();
        label(mail, 0, "邮件草稿箱", 21, INK);
        label(mail, 0, store.contains("subject") ? "1 封本地草稿" : "暂无草稿", 14, MUTED);
        if (store.contains("subject")) action(mail, R.id.draft_42,
            "打开草稿   ·   " + store.getString("subject", ""), MINT, this::draft);
        action(mail, R.id.new_draft, "新建草稿", BLUE, this::compose);
        if (store.contains("owner")) taskCard();
        action(page, R.id.reset_sample, "还原演示数据", WHITE, () -> { seed(); home(); });
    }

    private void backHome() {
        action(page, R.id.home, "返回工作区", WHITE, this::home);
    }

    private void thread() {
        ScrollView scroll = screen("设计小组", "群聊   /   3 位成员   ·   长按消息查看操作");
        LinearLayout message = card();
        label(message, 0, "我    ·    消息 #7", 14, MUTED);
        int member = store.getInt("member", -1);
        label(message, member == 3 ? R.id.member_3 : R.id.member_4,
            "@林夏  ·  U0" + member, 16, BLUE);
        TextView body = label(message, R.id.message_7, store.getString("message", ""), 20, INK);
        body.setOnLongClickListener(v -> { messageMenu(v); return true; });
        action(message, R.id.message_more, "更多操作  ⋯", MINT, () -> messageMenu(body));
        action(page, R.id.edit_message, "编辑这条消息", BLUE, this::edit);
        action(page, R.id.urgent, "预览紧急提醒", 0xffa6392a, this::urgent);
        if (store.contains("owner")) taskCard();
        backHome();
        LinearLayout replies = new LinearLayout(this);
        replies.setOrientation(LinearLayout.VERTICAL);
        add(page, replies, 0, 0);
        showReplies(replies);
        attachComposer(scroll, text -> {
            int index = store.getInt("sent", 0);
            if (!commit(store.edit().putString("reply" + index % 20, text).putInt("sent", index + 1)))
                return false;
            showReplies(replies);
            scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
            return true;
        });
    }

    private void showReplies(LinearLayout replies) {
        replies.removeAllViews();
        int count = store.getInt("sent", 0);
        for (int i = Math.max(0, count - 20); i < count; i++) {
            LinearLayout row = stack();
            row.setBackground(surface(MINT, 18));
            add(replies, row, 0, 12);
            label(row, 0, "我   ·   仅本机   #" + (8 + i), 13, MUTED);
            label(row, i == count - 1 ? R.id.latest_reply : 0,
                store.getString("reply" + i % 20, ""), 17, INK);
        }
    }

    private void messageMenu(View anchor) {
        LinearLayout menu = stack();
        menu.setPadding(dp(12), 0, dp(12), dp(12));
        PopupWindow popup = new PopupWindow(menu, dp(210), -2, true);
        popup.setBackgroundDrawable(surface(WHITE, 18));
        popup.setElevation(dp(12));
        popup.setOutsideTouchable(true);
        action(menu, R.id.menu_task, store.contains("owner") ? "修改待办" : "转为待办", BLUE, () -> {
            popup.dismiss();
            new TaskSheet().show();
        });
        action(menu, R.id.menu_edit, "编辑消息", WHITE, () -> {
            popup.dismiss();
            edit();
        });
        popup.showAsDropDown(anchor, 0, dp(4), Gravity.END);
    }

    private String taskSummary(int owner, boolean high) {
        return "林夏 · U0" + owner + (high ? "   /   高优先级" : "   /   普通优先级");
    }

    private void taskCard() {
        LinearLayout task = card();
        boolean done = store.getBoolean("done", false);
        label(task, R.id.task_state, done ? "已完成 · #7" : "待处理 · #7", 20, done ? MUTED : BLUE);
        label(task, R.id.task_summary, taskSummary(store.getInt("owner", 0),
            store.getBoolean("high", false)), 16, INK);
        action(task, R.id.open_task, "查看待办", MINT, this::taskDetail);
    }

    private void taskDetail() {
        screen("待办详情", "来源   /   设计小组   ·   消息 #7");
        LinearLayout detail = card();
        label(detail, R.id.task_source, store.getString("message", ""), 20, INK);
        label(detail, R.id.task_summary, taskSummary(store.getInt("owner", 0),
            store.getBoolean("high", false)), 16, BLUE);
        boolean done = store.getBoolean("done", false);
        action(page, R.id.toggle_done, done ? "重新打开待办" : "标记完成", BLUE, () -> {
            if (commit(store.edit().putBoolean("done", !done))) taskDetail();
        });
        action(page, R.id.goto_source, "查看来源消息", MINT, this::thread);
        backHome();
    }

    // The sheet owns the draft. Only the positive button in its child dialog writes it.
    private final class TaskSheet {
        private final Dialog sheet = new Dialog(OfficeActivity.this);
        private final RadioGroup owners = new RadioGroup(OfficeActivity.this);
        private final Switch priority = new Switch(OfficeActivity.this);
        private final TextView selection = new TextView(OfficeActivity.this);

        private void option(int id, String name) {
            RadioButton button = new RadioButton(OfficeActivity.this);
            button.setId(id);
            button.setText(name);
            button.setTextSize(17);
            button.setTextColor(INK);
            button.setMinHeight(dp(48));
            owners.addView(button, -1, -2);
        }

        private int owner() {
            int id = owners.getCheckedRadioButtonId();
            return id == R.id.owner_3 ? 3 : id == R.id.owner_4 ? 4 : 0;
        }

        private void refresh() {
            selection.setText(owner() == 0
                ? "请选择一位负责人" : taskSummary(owner(), priority.isChecked()));
        }

        void show() {
            sheet.requestWindowFeature(Window.FEATURE_NO_TITLE);
            sheet.setCanceledOnTouchOutside(true);
            LinearLayout panel = stack();
            panel.setPadding(dp(24), 0, dp(24), dp(24));
            View handle = new View(OfficeActivity.this);
            handle.setBackground(surface(0xffbac8d8, 3));
            LinearLayout.LayoutParams grip = new LinearLayout.LayoutParams(dp(44), dp(5));
            grip.gravity = Gravity.CENTER_HORIZONTAL;
            grip.setMargins(0, dp(16), 0, dp(16));
            LinearLayout dragArea = stack();
            dragArea.setPadding(0, 0, 0, 0);
            dragArea.setContentDescription("向下拖动关闭待办面板");
            dragArea.addView(handle, grip);
            dragArea.setOnTouchListener(new View.OnTouchListener() {
                private float start;
                @Override public boolean onTouch(View view, MotionEvent event) {
                    View decor = sheet.getWindow().getDecorView();
                    switch (event.getActionMasked()) {
                        case MotionEvent.ACTION_DOWN:
                            decor.animate().cancel();
                            start = event.getRawY() - decor.getTranslationY();
                            break;
                        case MotionEvent.ACTION_MOVE:
                            decor.setTranslationY(Math.max(0, event.getRawY() - start));
                            break;
                        case MotionEvent.ACTION_UP:
                            if (event.getRawY() - start >= dp(72)) { sheet.cancel(); break; }
                            decor.animate().translationY(0).setDuration(160).start();
                            break;
                        case MotionEvent.ACTION_CANCEL:
                            decor.animate().translationY(0).setDuration(160).start();
                            break;
                    }
                    return true;
                }
            });
            add(panel, dragArea, R.id.sheet_handle, 0);
            label(panel, R.id.sheet_title, store.contains("owner") ? "修改待办" : "新建待办", 24, INK);
            label(panel, 0, "设计小组   /   消息 #7", 14, MUTED);
            label(panel, 0, "负责人", 16, BLUE);
            option(R.id.owner_3, "林夏   ·   U03");
            option(R.id.owner_4, "林夏   ·   U04");
            add(panel, owners, 0, 4);
            if (store.contains("owner")) owners.check(store.getInt("owner", 0) == 3 ? R.id.owner_3 : R.id.owner_4);
            priority.setText("高优先级");
            priority.setTextSize(17);
            priority.setTextColor(INK);
            priority.setMinHeight(dp(48));
            priority.setChecked(store.getBoolean("high", false));
            add(panel, priority, R.id.high_priority, 4);
            selection.setTextSize(15);
            selection.setTextColor(BLUE);
            add(panel, selection, R.id.selection, 8);
            owners.setOnCheckedChangeListener((group, id) -> refresh());
            priority.setOnCheckedChangeListener((button, checked) -> refresh());
            refresh();
            action(panel, R.id.review_task, "核对待办", BLUE, () -> {
                if (owner() == 0) {
                    selection.setText("尚未选择负责人，请先选择成员");
                    return;
                }
                review();
            });
            action(panel, R.id.cancel_task, "放弃修改", WHITE, sheet::cancel);
            ScrollView scroll = new ScrollView(OfficeActivity.this);
            scroll.addView(panel);
            sheet.setContentView(scroll);
            Window window = sheet.getWindow();
            window.setGravity(Gravity.BOTTOM);
            window.setTitle("OfficeTaskSheet");
            GradientDrawable background = surface(WHITE, 0);
            float r = dp(26);
            background.setCornerRadii(new float[]{r,r,r,r,0,0,0,0});
            window.setBackgroundDrawable(background);
            window.setWindowAnimations(android.R.style.Animation_InputMethod);
            sheet.show();
            window.setLayout(-1, -2);
        }

        private void review() {
            int selected = owner();
            boolean high = priority.isChecked();
            Dialog dialog = new Dialog(OfficeActivity.this);
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            LinearLayout panel = stack();
            label(panel, R.id.review_title, "保存这条待办？", 22, INK);
            label(panel, 0, store.getString("message", ""), 17, MUTED).setMaxLines(3);
            label(panel, R.id.review_summary, taskSummary(selected, high), 16, BLUE);
            action(panel, R.id.confirm_task, "确认保存", BLUE, () -> {
                if (!commit(store.edit().putInt("owner", selected).putBoolean("high", high))) return;
                dialog.dismiss();
                sheet.dismiss();
                thread();
            });
            action(panel, R.id.revise_task, "返回修改", WHITE, dialog::cancel);
            showDialogPanel(dialog, panel, "OfficeTaskReview");
        }
    }

    private void edit() {
        screen("编辑消息", "消息 #7   /   仅替换正文");
        int member = store.getInt("member", -1);
        label(page, 0, "提及   @林夏  ·  U0" + member, 16, BLUE);
        label(page, 0, "原文   " + store.getString("message", ""), 15, MUTED);
        EditText revision = input(R.id.revision, "输入新的正文");
        action(page, R.id.save_message, "保存修改", BLUE, () -> {
            String value = revision.getText().toString().trim();
            if (value.isEmpty()) { revision.setError("请输入正文"); return; }
            if (commit(store.edit().putString("message", value))) thread();
        });
        action(page, 0, "取消", WHITE, this::thread);
    }

    private void urgent() {
        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(false);
        LinearLayout panel = stack();
        panel.setBackground(surface(WHITE, 20));
        label(panel, 0, "紧急提醒", 22, 0xffa6392a);
        label(panel, R.id.urgent_body, "会议地点已变更，请确认。", 17, INK);
        action(panel, R.id.acknowledge, "我已知晓", BLUE, () -> {
            dialog.dismiss();
            thread();
            label(page, R.id.acknowledged, "已确认提醒", 16, BLUE).setGravity(Gravity.CENTER);
        });
        showDialogPanel(dialog, panel, "OfficeUrgent");
    }

    private void showDialogPanel(Dialog dialog, LinearLayout panel, String title) {
        dialog.setContentView(panel);
        dialog.getWindow().setTitle(title);
        dialog.getWindow().setBackgroundDrawable(surface(WHITE, 20));
        dialog.show();
        dialog.getWindow().setLayout(Math.min(dp(360), getResources().getDisplayMetrics().widthPixels - dp(40)), -2);
    }

    private void compose() {
        screen("新建草稿", "保存在本机，替换上次草稿。没有发送功能。");
        EditText subject = input(R.id.subject, "主题");
        EditText body = input(R.id.body, "正文");
        action(page, R.id.save_draft, "存入草稿箱", BLUE, () -> {
            String title = subject.getText().toString().trim();
            String content = body.getText().toString().trim();
            if (title.isEmpty()) { subject.setError("请输入主题"); return; }
            if (content.isEmpty()) { body.setError("请输入正文"); return; }
            if (commit(store.edit().putString("subject", title).putString("body", content))) home();
        });
        backHome();
    }

    private void draft() {
        screen("草稿详情", "本地邮件   /   #42");
        LinearLayout mail = card();
        label(mail, R.id.draft_state, "草稿 · 未发送", 14, BLUE);
        label(mail, R.id.subject, store.getString("subject", ""), 22, INK);
        label(mail, R.id.body, store.getString("body", ""), 17, MUTED);
        backHome();
    }
}

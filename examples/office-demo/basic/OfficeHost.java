package dev.taphound.office;

import android.app.Activity;
import android.widget.ScrollView;
import java.util.function.Predicate;

/** SDK-only fixture. The optional Compose build supplies its own host. */
abstract class OfficeHost extends Activity {
    protected void attachComposer(ScrollView thread, Predicate<String> onSend) {}
}

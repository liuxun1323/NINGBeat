package quad_native;

import android.content.Context;
import android.view.MotionEvent;
import android.view.Surface;

/**
 * JNI bridge to libphira.so (miniquad + Phira).
 *
 * Method names must match the exported JNI symbols
 * {@code Java_quad_1native_QuadNative_*} in libphira.so. Parameter types
 * mirror the reference shell's native signatures.
 */
public class QuadNative {

    static {
        System.loadLibrary("c++_shared");
        System.loadLibrary("phira");
        // 与参考壳 <clinit> 一致：库加载后立即初始化 inputbox 后端，
        // 不在 Activity.onCreate 里调用。
        initializeEnvironment();
    }

    // ---- miniquad lifecycle / context ----
    public static native void initializeContext(Context activity);
    public static native void releaseContext();
    public static native void activityOnCreate(Object activity);
    public static native void activityOnResume();
    public static native void activityOnPause();
    public static native void activityOnDestroy();

    // ---- miniquad surface callbacks ----
    public static native void surfaceOnSurfaceCreated(Surface surface);
    public static native void surfaceOnSurfaceDestroyed(Surface surface);
    public static native void surfaceOnSurfaceChanged(Surface surface, int width, int height);
    public static native void surfaceOnTouch(int id, int phase, float x, float y, long time);
    public static native void surfaceOnKeyDown(int keycode);
    public static native void surfaceOnKeyUp(int keycode);
    public static native void surfaceOnCharacter(int character);

    // ---- Phira environment ----
    public static native void initializeEnvironment();
    public static native void prprActivityOnPause();
    public static native void prprActivityOnResume();
    public static native void prprActivityOnDestroy();
    public static native void setDataPath(String path);
    public static native void setTempDir(String path);
    public static native void setDpi(int dpi);
    public static native void setChosenFile(String file);
    public static native void setDeepLink(String url);
    public static native void markImport();
    public static native void markImportRespack();
    public static native void setInputText(String text);
    public static native void setNingEnv(String key, String value);

    // ---- miniquad/Phira input preprocessing (native side stub) ----
    public static native void preprocessInput(MotionEvent event, float x, float y, boolean mouse, boolean virtual);

    // ---- chart export via Storage Access Framework ----
    public static native void processExportFd(Object uri, int fd);

    // ---- HYKB login SDK callbacks ----
    public static native void hykbLoginCallback(int code, long uid, String nick, String accessToken);
    public static native void hykbFcmCallback(int code);
}

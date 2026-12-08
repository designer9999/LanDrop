# Project specific R8 rules. The Tauri and wry rules are generated next to this file
# (proguard-tauri.pro, proguard-wry.pro) and shipped by the Tauri Android library.

# Keep source file names and line numbers so a release stack trace can be decoded with
# the mapping file R8 writes to app/build/outputs/mapping/<variant>/mapping.txt.
-keepattributes SourceFile,LineNumberTable

# Tauri finds the plugin by class name through JNI and its commands through reflection.
-keep @app.tauri.annotation.TauriPlugin class io.github.designer9999.landrop.** {
    public <init>(android.app.Activity);
    @app.tauri.annotation.Command <methods>;
    @app.tauri.annotation.ActivityCallback <methods>;
    @app.tauri.annotation.PermissionCallback <methods>;
}

# Jackson fills command arguments by field name through reflection. Tauri's own rule only
# covers public classes; these are Kotlin `internal`, which merely happens to compile to
# JVM-public, so they are kept explicitly, with their members and names.
-keep @app.tauri.annotation.InvokeArg class io.github.designer9999.landrop.** {
    *;
}

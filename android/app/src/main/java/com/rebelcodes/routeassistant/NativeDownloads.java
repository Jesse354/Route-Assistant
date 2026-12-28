package com.rebelcodes.routeassistant;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

final class NativeDownloads {
    static final String DOCUMENT_START_HOOK =
        "(function(){"
            + "if(window.__raNativeDownloadHook)return;"
            + "window.__raNativeDownloadHook=true;"
            + "var blobs=Object.create(null);"
            + "var create=URL.createObjectURL.bind(URL);"
            + "var revoke=URL.revokeObjectURL.bind(URL);"
            + "URL.createObjectURL=function(obj){var url=create(obj);try{blobs[url]=obj;}catch(e){}return url;};"
            + "URL.revokeObjectURL=function(url){setTimeout(function(){try{delete blobs[url];}catch(e){}revoke(url);},4000);};"
            + "function saveBlob(filename,blob){"
            + "if(!blob||!window.RouteAssistantNative)return;"
            + "var reader=new FileReader();"
            + "reader.onloadend=function(){"
            + "var result=String(reader.result||'');"
            + "var comma=result.indexOf(',');"
            + "var b64=comma>=0?result.slice(comma+1):result;"
            + "window.RouteAssistantNative.saveBase64(String(filename||'download'),String(blob.type||'application/octet-stream'),b64);"
            + "};"
            + "reader.readAsDataURL(blob);"
            + "}"
            + "document.addEventListener('click',function(e){"
            + "var a=e.target&&e.target.closest?e.target.closest('a[download]'):null;"
            + "if(!a)return;"
            + "var href=a.href||'';"
            + "var blob=blobs[href];"
            + "if(!blob&&href.indexOf('blob:')!==0&&href.indexOf('data:')!==0)return;"
            + "e.preventDefault();e.stopPropagation();"
            + "if(blob){saveBlob(a.download||'download',blob);return;}"
            + "if(href.indexOf('data:')===0){"
            + "var comma=href.indexOf(',');"
            + "var meta=href.slice(5,comma);"
            + "var mime=meta.split(';')[0]||'application/octet-stream';"
            + "window.RouteAssistantNative.saveBase64(a.download||'download',mime,href.slice(comma+1));"
            + "}"
            + "},true);"
            + "})();";

    private final Activity activity;

    NativeDownloads(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public void saveBase64(String filename, String mimeType, String base64) {
        activity.runOnUiThread(() -> {
            try {
                byte[] bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
                Uri uri = writeDownload(safeName(filename), mimeType == null ? "application/octet-stream" : mimeType, bytes);
                Toast.makeText(activity, "Saved " + safeName(filename), Toast.LENGTH_SHORT).show();
                openSavedFile(uri, mimeType);
            } catch (Exception err) {
                Toast.makeText(activity, "Could not save that file.", Toast.LENGTH_LONG).show();
            }
        });
    }

    static void openHttpDownload(Activity activity, String url, String mimeType, String contentDisposition) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Exception err) {
            String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
            Toast.makeText(activity, "Could not download " + name, Toast.LENGTH_LONG).show();
        }
    }

    private Uri writeDownload(String filename, String mimeType, byte[] bytes) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
            Uri uri = activity.getContentResolver().insert(collection, values);
            if (uri == null) throw new IllegalStateException("MediaStore insert failed");
            try (OutputStream out = activity.getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("No output stream");
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            activity.getContentResolver().update(uri, values, null, null);
            return uri;
        }

        File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = activity.getFilesDir();
        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Downloads folder unavailable");
        File file = new File(dir, filename);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
    }

    private void openSavedFile(Uri uri, String mimeType) {
        if (uri == null) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mimeType == null ? "*/*" : mimeType);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Exception ignored) {
            // File is still saved even if no viewer is installed.
        }
    }

    private static String safeName(String filename) {
        String name = filename == null ? "download" : filename.trim();
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        return name.isEmpty() ? "download" : name;
    }
}

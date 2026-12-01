package expo.modules.weekendshare

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

// Shares several files at once (2026-12-01): the scenario cards go out
// together as one multi-picture share. The files are handed out through
// expo-sharing's own FileProvider, which covers the app's cache folder.
class WeekendShareModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WeekendShare")

    // file:// paths in; resolves once the share chooser is open.
    AsyncFunction("shareFiles") { paths: List<String> ->
      val context = appContext.reactContext ?: throw CodedException("Couldn't open the share sheet.")
      val authority = "${context.packageName}.SharingFileProvider"
      val uris = ArrayList(
        paths.mapNotNull { Uri.parse(it).path }.map { FileProvider.getUriForFile(context, authority, File(it)) }
      )
      if (uris.isEmpty()) throw CodedException("Nothing to share.")
      val send = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
        type = "image/png"
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        clipData = ClipData.newRawUri(null, uris[0]).also { clip -> uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) } }
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = Intent.createChooser(send, null).apply { addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION) }
      val activity = appContext.currentActivity
      if (activity != null) {
        activity.startActivity(chooser)
      } else {
        context.startActivity(chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
      true
    }
  }
}

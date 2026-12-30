package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.os.bundleOf
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** An error the app's JavaScript receives, named as the iOS module names it. */
internal class EngineException(code: String, message: String) : CodedException(code, message, null)

class WalletEngineModule : Module() {
  companion object {
    /**
     * One for the process. Reloading the app's JavaScript makes a new module, and a second page
     * could not open the PXE's data while the first holds it.
     */
    private var host: EngineHost? = null

    /** Where `setWorkPace` keeps the pace the app learned, as iOS's `workPaceKey`. */
    private const val WORK_PACE = "workPace.proving"

    /** The page's requests that create a passkey (`CreatingMethod` in its protocol). */
    private val creating = setOf("createPasskey", "signUp")
    /** The page's requests that make a phone key (`PhoneKeyMethod` in its protocol). */
    private val phoneKeyMaking = setOf("signUpAction", "keyAddCreate")
    /** The page's requests that create a backup passkey (`BackupPasskeyMethod` in its protocol). */
    private val backupCreating = setOf("signUpAction", "keyAddCreate")
    /** The passkey a sign-up created whose account the page has not opened yet. */
    private var signUpPasskey: ByteArray? = null
    /**
     * The page's requests that take a recorded passkey answer, the key the phone kept or a phone
     * key's secret, which a release build refuses from JavaScript.
     */
    private val recorded = setOf("signIn", "createPasskeyFromRecord", "reopen", "phoneKeySignIn")
    /**
     * The sheet's title while the phone key opens an account, over its @tag.
     */
    private const val PHONE_KEY_SIGN_IN_TITLE = "Log in"

    /** A debug build: one a person can attach a debugger to, which no store build is. */
    internal fun debuggable(context: Context): Boolean =
      (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    /** Whether the page's reply, an `EngineReply`, says the request went through. */
    internal fun accepted(reply: String): Boolean =
      runCatching { JSONObject(reply).optBoolean("ok") }.getOrDefault(false)

    internal fun started(): EngineHost =
      host ?: throw EngineException("WalletEngineNotStarted", "The wallet page has not started.")
  }

  private val context: Context
    get() = appContext.reactContext ?: throw EngineException(
      "WalletEngineNoContext", "The app has no context to host the wallet page yet.")

  private fun activity(): Activity = appContext.currentActivity ?: throw EngineException(
    "WalletEngineNoWindow", "The app has no window to hold the wallet page yet.")

  override fun definition() = ModuleDefinition {
    Name("WalletEngine")

    Events("onState", "onStores", "onProvedPart")

    /** Starts the page if it is not running. Resolves with the page's last state, as JSON, or null. */
    AsyncFunction("start") Coroutine { ->
      withContext(Dispatchers.Main) {
        val host = host ?: makeHost()
        appContext.currentActivity?.let(host::attach)
        host.onState = { json -> sendEvent("onState", bundleOf("state" to json)) }
        host.onStores = { json -> sendEvent("onStores", bundleOf("values" to json)) }
        host.onProvedPart = { sendEvent("onProvedPart") }
        host.state
      }
    }

    AsyncFunction("request") Coroutine { method: String, params: String ->
      withContext(Dispatchers.Main) {
        // A release build signs in through `signInWithPasskey`, `openKeptAccount` and
        // `signInWithPhoneKey` alone, and creates a passkey through `requestCreating` alone, so its
        // JavaScript never holds a passkey's answer, the key the phone kept or a phone key's secret.
        if (method in recorded && !debuggable(context)) {
          throw EngineException("WalletEngineRefused", "Only a passkey sheet's answer reaches $method.")
        }
        val host = started()
        if (method != "signIn") return@withContext host.request(method, params)
        // A development build's recorded answer, which may come while the page loads, as a
        // passkey's may.
        host.untilLoaded()
        val reply = host.request(method, params)
        val credential = runCatching { JSONObject(params).opt("credentialId") as? String }.getOrNull()
        if (credential != null) remember(reply, credential)
        reply
      }
    }

    /**
     * A payment the user has just confirmed: the page may ask the signed-in passkey for one
     * signature while the request runs. Only a request the page's signing policy allows opens
     * that window, and an action request only for the action it names.
     */
    AsyncFunction("requestSigned") Coroutine { method: String, params: String ->
      withContext(Dispatchers.Main) {
        val host = started()
        if (SigningPolicy.bundled(context)?.signs(method, params) != true) {
          throw EngineException("WalletEngineRefused", "$method takes no signature.")
        }
        host.signer.approving { host.request(method, params) }
      }
    }

    /**
     * A sign-up the user has just confirmed: the page may have Android create one passkey while the
     * request runs, and read it once. The passkey it created signs from then on.
     */
    AsyncFunction("requestCreating") Coroutine { method: String, params: String ->
      withContext(Dispatchers.Main) {
        val host = started()
        if (method !in creating) throw EngineException("WalletEngineRefused", "$method creates no passkey.")
        val (reply, created) = host.creator.approving { host.request(method, params) }
        // A sign-up that failed after its passkey tries again with that passkey, which the page
        // doesn't create again.
        val signingUp = method == "signUp"
        val credential = created ?: if (signingUp) signUpPasskey else null
        if (signingUp) signUpPasskey = if (accepted(reply)) null else credential
        // The page creates a passkey only while no account is signed in, and the account that
        // follows opens with it. A sign-up's account is the one the phone remembers.
        if (accepted(reply) && credential != null) {
          host.signer.credential = credential
          if (signingUp) remember(reply, credential.base64url(), signingUp = true)
        }
        reply
      }
    }

    /**
     * A backup passkey the user has just chosen to add: the page may have Android create one
     * passkey on a security key or in another password manager while the request runs, and read it
     * once. The sign-up passkey keeps signing, and the phone remembers no account by the backup.
     */
    AsyncFunction("requestBackupPasskey") Coroutine { method: String, params: String ->
      withContext(Dispatchers.Main) {
        val host = started()
        if (method !in backupCreating) {
          throw EngineException("WalletEngineRefused", "$method creates no backup passkey.")
        }
        host.creator.approving(backup = true) { host.request(method, params) }.first
      }
    }

    /** Where this phone can make a backup passkey now: `securityKey`, `manager`. */
    Function("backupPasskeyPlaces") {
      PasskeyCreator.BACKUP_PLACES
    }

    /**
     * A choice the user has just confirmed: the page may have the phone make one phone key while the
     * request runs. The key's secret goes from the Keystore to the page, never to JavaScript.
     */
    AsyncFunction("requestPhoneKey") Coroutine { method: String, params: String ->
      withContext(Dispatchers.Main) {
        val host = started()
        if (method !in phoneKeyMaking) {
          throw EngineException("WalletEngineRefused", "$method makes no phone key.")
        }
        host.phoneKeys.approving(context) { host.request(method, params) }
      }
    }

    /** Whether this phone can make a phone key: it has a strong fingerprint or face set up. */
    Function("phoneKeyAvailable") {
      PhoneKey.available(context)
    }

    /**
     * MOB-283 spike: proves the steps in the app's files/spike/<name> with the app's own prover, and
     * gives the seconds it took.
     */
    AsyncFunction("spikeProve") Coroutine { name: String ->
      withContext(Dispatchers.IO) {
        val steps = java.io.File(context.filesDir, "spike/$name").readBytes()
        val started = android.os.SystemClock.elapsedRealtime()
        ChonkProver.prove(context, null, steps)
        (android.os.SystemClock.elapsedRealtime() - started) / 1000.0
      }
    }

    /** The bundled page's passkey domain, null when it names none. */
    Function("passkeyDomain") {
      PasskeyRequest.bundled(context)?.rpId
    }

    /** The accounts the phone remembers,
     * `[{ tag, credentialId, registering?, passkeys?, phoneKeySlot? }]` in
     * JSON, the last used first. Read at once, so the app can offer them on its first frame. */
    Function("rememberedAccounts") {
      RememberedAccount.json(RememberedAccount.read(context))
    }

    /** The passkeys the phone has seen on a security key, by id in base64url. Read at once. */
    Function("securityKeyPasskeys") {
      SecurityKeyPasskeys.all(context)
    }

    /** Forgets the account whose last used passkey is `credentialId`. The key the phone kept is the
     * last used account's, so it goes with that account. */
    Function("forgetRememberedAccount") { credentialId: String ->
      val remembered = RememberedAccount.read(context)
      if (remembered.firstOrNull()?.credentialId == credentialId) {
        val app = context.applicationContext
        val currentHost = host
        if (currentHost != null) {
          currentHost.forgetTransferCheck(app)
        } else {
          CoroutineScope(Dispatchers.IO).launch { TransferCheck.deleteBundle(app) }
        }
        runCatching { KeptAccount.shared(context).forget() }
      }
      RememberedAccount.write(context, RememberedAccount.removing(credentialId, remembered))
    }

    /** The account `tag` has registered its @tag, so the way in lists it with the others. */
    Function("rememberRegistered") { tag: String ->
      val remembered = RememberedAccount.read(context)
      RememberedAccount.write(context, RememberedAccount.registered(tag, remembered))
    }

    /** The passkey ids of the remembered accounts this phone's phone key opens now, `[credentialId]`
     * in JSON, the last used first. Read off the JS thread with no sheet: an account whose key can't
     * be read is left out. */
    AsyncFunction("phoneKeySignIns") {
      runCatching {
        val ids = RememberedAccount.phoneKeySignIns(RememberedAccount.read(context)) { slot ->
          runCatching { PhoneKey(context, slot).state() == PhoneKey.State.READY }.getOrDefault(false)
        }
        JSONArray(ids).toString()
      }.getOrDefault("[]")
    }

    /** Whether the phone keeps an account that opens with a fingerprint or face. Read at once, so the
     * launch knows whether to show the passkey sheet. */
    Function("keepsAccount") {
      KeptAccount.shared(context).keeps()
    }

    /** How this phone checks its owner, `{ kind, ready }`, or null with no fingerprint or face sensor. */
    Function("unlockMethod") {
      UnlockMethod.current(context)
    }

    /** Asks for a fingerprint or face once the app is in front, then hands the account the phone kept
     * to the page's `reopen`, once the page has loaded: the account opens without its passkey, and
     * its passkey signs its payments. `{ outcome, reply }`: `opened` with the page's reply, or
     * `none`, `cancelled`, `fallback` or `invalidated`. The kept key goes from the Keystore to the
     * page, never to JavaScript. */
    AsyncFunction("openKeptAccount") Coroutine { ->
      withContext(Dispatchers.Main) {
        val host = started()
        val window = activity() as? FragmentActivity ?: throw EngineException(
          "WalletEngineNoWindow", "The app has no window to show the fingerprint sheet in.")
        val tag = RememberedAccount.read(context).firstOrNull()?.tag
        val prompt = UnlockPrompt(window)
        // The Keystore may sit in StrongBox, whose calls are slow for the main thread; the sheet
        // needs it.
        val opening = withContext(Dispatchers.IO) {
          KeptAccount.shared(context).open { cipher ->
            withContext(Dispatchers.Main) { prompt.check(cipher, tag) }
          }
        }
        val record = when (opening) {
          is KeptOpening.Record -> opening.record
          KeptOpening.None -> return@withContext mapOf("outcome" to "none")
          KeptOpening.Cancelled -> return@withContext mapOf("outcome" to "cancelled")
          KeptOpening.Fallback -> return@withContext mapOf("outcome" to "fallback")
          KeptOpening.Invalidated -> return@withContext mapOf("outcome" to "invalidated")
        }
        host.untilLoaded()
        val reply = host.request("reopen", record)
        val id = KeptAccount.credential(record)
        val credential = id?.let { runCatching { Base64.getUrlDecoder().decode(it) }.getOrNull() }
        if (accepted(reply) && id != null && credential != null) {
          host.signer.credential = credential
          remember(reply, id)
        }
        mapOf("outcome" to "opened", "reply" to reply)
      }
    }

    /** The look the app's Settings picked, as the app wrote it in JSON, or null. Read at once, so the
     * app draws it on its first frame. */
    Function("appearance") {
      AppearanceChoice.read(context)
    }

    /** Keeps the look the app's Settings picked, so the next launch opens in its theme, and from
     * Android 12 the system's splash screen too. */
    Function("setAppearance") { json: String ->
      if (!AppearanceChoice.write(context, json)) {
        throw EngineException("WalletEngineRefused", "The appearance to keep is not a JSON object.")
      }
      AppearanceChoice.apply(context, json)
    }

    /** How often the background job checks for payments, in minutes, as Settings picked. */
    Function("checkEvery") {
      TransferCheck.every(context)
    }

    /** Keeps how often the background job checks, from the app's next leave. */
    Function("setCheckEvery") { minutes: Int ->
      if (minutes !in 1..1440) throw EngineException("WalletEngineRefused", "The check interval must be 1 to 1440 minutes.")
      TransferCheck.setEvery(context, minutes)
    }

    /** The pace the app learned of each payment's steps, as the app wrote it in JSON, or null. */
    Function("workPace") {
      walletPreferences(context).getString(WORK_PACE, null)
    }

    /** Keeps the pace the app learned, for the next launch. */
    Function("setWorkPace") { json: String ->
      walletPreferences(context).edit().putString(WORK_PACE, json).apply()
    }

    /** The app's version and build number, from its package. */
    Function("appVersion") {
      AppVersion.of(context).fields
    }

    /**
     * What the payment's notification says while it runs, how it ended once it has an `outcome`,
     * or null once the app has nothing to say (internal-docs/mobile/android.md, "Leaving the app"). It asks
     * for no permission: the person turns notifications on in Settings.
     */
    Function("describeWork") { words: WorkWords? ->
      val app = context.applicationContext
      ContextCompat.getMainExecutor(app).execute {
        val outcome = words?.outcome
        val away = appAway()
        when {
          words == null -> {
            Log.i(WORK_TAG, WorkLogCopy.nothingToDescribe)
            WorkService.describe(app, null)
          }
          outcome != null -> {
            Log.i(WORK_TAG, WorkLogCopy.paymentEnded(outcome == "sent", away))
            WorkService.ended(app, words, outcome == "sent", away)
          }
          else -> {
            Log.i(WORK_TAG, WorkLogCopy.described(words.done, words.total, away))
            WorkService.describe(app, words)
          }
        }
      }
    }

    /** What the notification says of work that is no payment, or null once none of it has words. */
    Function("nameWork") { title: String? ->
      ContextCompat.getMainExecutor(context).execute { WorkService.name(title) }
    }

    /**
     * Whether Android shows the payment's notification, so a payment shows while the app is away:
     * the app may post notifications, and the person left its channel on.
     */
    Function("canShowWork") {
      WorkService.canNotify(context)
    }

    /**
     * Asks the person to let the app post notifications while Android still lets the app ask, and
     * otherwise opens the app's notification settings, where only the person turns them on or off.
     */
    Function("changeShowingWork") {
      appContext.currentActivity?.let { activity ->
        ContextCompat.getMainExecutor(activity).execute { WorkService.changeNotifying(activity) }
      }
    }

    /** Asks Android for a passkey and hands its answer to the page's `signIn`. Null when the user
     * dismissed the sheet. With `credentialId`, base64url, Android offers that passkey alone. The
     * page may still be loading: the answer waits for it. */
    AsyncFunction("signInWithPasskey") Coroutine { credentialId: String? ->
      withContext(Dispatchers.Main) {
        val host = started()
        val request = PasskeyRequest.bundled(context) ?: throw EngineException(
          "WalletEnginePasskeyUnavailable", "This build cannot ask Android for a passkey.")
        val allowed = credentialId?.let {
          runCatching { Base64.getUrlDecoder().decode(it) }.getOrNull()
            ?: throw EngineException("WalletEngineRefused", "$it is not a passkey's id in base64url.")
        }
        val onSecurityKey = allowed != null && SecurityKeyPasskeys.holds(context, allowed)
        val asked = PasskeyPrompt(activity()).ask(request, allowed, onSecurityKey)
          ?: return@withContext null
        if (asked.onSecurityKey) SecurityKeyPasskeys.remember(context, asked.credential)
        host.untilLoaded()
        val reply = host.request("signIn", asked.answer)
        // The passkey of the account the page holds signs its payments. A sign-in the page
        // refused leaves the account it held, and its passkey, as they were.
        if (accepted(reply)) host.signer.credential = asked.credential
        remember(reply, asked.credential.base64url())
        reply
      }
    }

    /** Asks for a fingerprint or face once the app is in front, then hands the phone key of the
     * remembered account whose passkey is `credentialId`, with its secret, to the page's
     * `phoneKeySignIn`, once the page has loaded: the account opens with its phone key, and its
     * passkey signs its payments. Null when the person closed the sheet. The secret goes from the
     * Keystore to the page, never to JavaScript. */
    AsyncFunction("signInWithPhoneKey") Coroutine { credentialId: String ->
      withContext(Dispatchers.Main) {
        val host = started()
        val remembered = RememberedAccount.read(context)
        val (account, slot) = RememberedAccount.withPhoneKey(credentialId, remembered)
          ?: throw PhoneKeyMissingException()
        val credential = runCatching { Base64.getUrlDecoder().decode(credentialId) }.getOrNull()
          ?: throw EngineException("WalletEngineRefused", "$credentialId is not a passkey's id in base64url.")
        val window = activity() as? FragmentActivity ?: throw EngineException(
          "WalletEngineNoWindow", "The app has no window to show the fingerprint sheet in.")
        val key = PhoneKey(context, slot)
          .open(window, PHONE_KEY_SIGN_IN_TITLE, "@${account.tag}", PhoneKeyMaker.CANCEL)
          ?: return@withContext null
        val params = JSONObject()
          .put("tag", account.tag)
          .put("credentialId", credentialId)
          .put(
            "phoneKey",
            JSONObject()
              .put("credentialId", key.credentialId)
              .put("pubkey", key.pubkey)
              .put("secret", key.secret),
          )
        host.untilLoaded()
        val reply = host.request("phoneKeySignIn", params.toString())
        // The remembered passkey signs the account's payments, and stays the one the phone
        // remembers it by.
        if (accepted(reply)) {
          host.signer.credential = credential
          remember(reply, credentialId)
        }
        reply
      }
    }

    /** An activity made again, as after Android ended it in the background, takes the web view. */
    OnActivityEntersForeground {
      val activity = appContext.currentActivity ?: return@OnActivityEntersForeground
      host?.attach(activity)
    }
  }

  /** Remembers the account a sign-in or a sign-up by `credential` opened, as its reply says. */
  private fun remember(reply: String, credential: String, signingUp: Boolean = false) {
    val remembered = RememberedAccount.read(context)
    val next = RememberedAccount.after(reply, credential, remembered, signingUp)
    RememberedAccount.write(context, next)
  }

  private fun makeHost(): EngineHost {
    val activity = activity()
    if (!EnginePage.bundled(activity.assets)) {
      throw EngineException(
        "WalletEnginePageMissing",
        "The app was built without the wallet page. Run `pnpm engine:sync`, then build it again.")
    }
    if (!EngineHost.supported()) {
      throw EngineException(
        "WalletEngineWebViewOutdated",
        "This phone's Android System WebView is too old to host the wallet. Update it from Google Play.")
    }
    return EngineHost(activity).also { host = it }
  }
}

/**
 * What `describeWork` takes from JavaScript: the notification's words, how many of the work's
 * `total` steps are `done`, and once it ended, its `outcome`, "sent" or "failed". `stalled` is what
 * to say once the app can no longer follow the payment while it is away.
 */
class WorkWords : Record {
  @Field val title: String = ""
  @Field val subtitle: String = ""
  @Field val done: Int = 0
  @Field val total: Int = 0
  @Field val outcome: String? = null
  @Field val stalled: String? = null
  /** The bar the app drew from how long each step usually takes on this phone. */
  @Field val bar: WorkBarRecord = WorkBarRecord()
  /** The first step waits on the network or the passkey, before its work starts. */
  @Field val waiting: Boolean = false
}

/** The bar in `WorkWords`, as `BarPlan` holds it. */
class WorkBarRecord : Record {
  @Field val marks: List<Int> = listOf(0)
  @Field val steps: List<WorkBarStep> = emptyList()
  @Field val waitingEnd: Int = 0
  @Field val tail: Int = 0

  fun plan() = BarPlan(marks, steps.map { BarStep(it.front, it.away, it.parts) }, waitingEnd, tail)
}

/** One step of `WorkBarRecord`, as `BarStep` holds it. */
class WorkBarStep : Record {
  @Field val front: Double = 0.0
  @Field val away: Double = 0.0
  @Field val parts: Int? = null
}

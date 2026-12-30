// Drops every log line of the process. Android's Java and native loggers both end in liblog, which hands each line to
// the function set here. Of the SDK's lines about the chip read it keeps only when they came and which of a few fixed
// words they held.
#include <android/log.h>
#include <jni.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

namespace {

enum Fact { kFoundAt, kDoneAt, kStopped, kReasons, kStatusWord, kDropped, kFactCount };
std::atomic<jlong> facts[kFactCount];

// Bit n of kReasons. Quiet.kt lists them in this order.
constexpr const char* kReasonWords[] = {
    "KeyRefusedException",
    "TagLostException",
    "CardServiceProtocolException",
    "CardServiceException",
    "IOException",
};

jlong now() {
  timespec time{};
  clock_gettime(CLOCK_BOOTTIME, &time);
  return time.tv_sec * 1000LL + time.tv_nsec / 1000000;
}

bool starts(const char* text, const char* with) { return strncmp(text, with, strlen(with)) == 0; }

void drop(const __android_log_message* line) {
  facts[kDropped]++;
  if (line->tag == nullptr || line->message == nullptr || strcmp(line->tag, "ZKPassport") != 0) return;
  const char* text = line->message;
  if (starts(text, "Chip found")) {
    facts[kFoundAt] = now();
    facts[kDoneAt] = facts[kReasons] = facts[kStatusWord] = 0;
  } else if (starts(text, "Chip read done")) {
    facts[kDoneAt] = now();
  } else if (starts(text, "Chip read failed") && strstr(text, "ChipNotReachedException") == nullptr) {
    facts[kStopped]++;
  }
  for (size_t reason = 0; reason < sizeof(kReasonWords) / sizeof(*kReasonWords); reason++) {
    if (strstr(text, kReasonWords[reason]) != nullptr) facts[kReasons] |= 1LL << reason;
  }
  if (const char* word = strstr(text, "SW = 0x")) facts[kStatusWord] = strtol(word + 7, nullptr, 16) & 0xFFFF;
}

// Ends the process with no crash report: Android's own copies registers and memory into the log and a file.
void end(int signal) { _exit(100 + signal); }

}  // namespace

extern "C" JNIEXPORT void JNICALL Java_money_zk_passportcheck_Quiet_install(JNIEnv*, jobject) {
  __android_log_set_logger(drop);
  struct sigaction action{};
  action.sa_handler = end;
  action.sa_flags = SA_ONSTACK;
  for (int signal : {SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGSEGV, SIGSYS, SIGTRAP}) sigaction(signal, &action, nullptr);
}

extern "C" JNIEXPORT jlongArray JNICALL Java_money_zk_passportcheck_Quiet_facts(JNIEnv* env, jobject) {
  jlong copy[kFactCount];
  for (int fact = 0; fact < kFactCount; fact++) copy[fact] = facts[fact];
  jlongArray result = env->NewLongArray(kFactCount);
  env->SetLongArrayRegion(result, 0, kFactCount, copy);
  return result;
}

extern "C" JNIEXPORT void JNICALL Java_money_zk_passportcheck_Quiet_forget(JNIEnv*, jobject) {
  for (int fact = 0; fact < kDropped; fact++) facts[fact] = 0;
}

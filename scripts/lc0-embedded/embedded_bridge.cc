/*
  In-process C ABI bridge for Leela Chess Zero (Lc0) on Android.
  Licensed under GPL-3.0 (same license as Lc0).

  Runs Lc0's Engine + UciLoop on a dedicated worker thread using a custom
  StringUciResponder backed by thread-safe queues — never touches stdin/stdout
  (fd 0/1) and catches all C++ exceptions so driver errors never abort the host.
*/

#include <condition_variable>
#include <cstddef>
#include <cstring>
#include <deque>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifdef __ANDROID__
#include <android/log.h>
#define LC0_LOGI(...) __android_log_print(ANDROID_LOG_INFO, "lc0_embedded", __VA_ARGS__)
#define LC0_LOGE(...) __android_log_print(ANDROID_LOG_ERROR, "lc0_embedded", __VA_ARGS__)
#else
#define LC0_LOGI(...) ((void)0)
#define LC0_LOGE(...) ((void)0)
#endif

#include "chess/board.h"
#include "chess/uciloop.h"
#include "default_search.h"
#include "engine.h"
#include "neural/shared_params.h"
#include "search/register.h"
#include "utils/commandline.h"
#include "utils/configfile.h"
#include "utils/esc_codes.h"
#include "utils/exception.h"
#include "utils/filesystem.h"
#include "utils/logging.h"
#include "version.h"

namespace {

std::once_flag g_lc0_global_init_once;

void EnsureGlobalInit() {
  std::call_once(g_lc0_global_init_once, []() {
    lczero::EscCodes::Init();
    lczero::InitializeMagicBitboards();
    static const char* kArgv[] = {"lc0_embedded"};
    lczero::CommandLine::Init(1, kArgv);
    LC0_LOGI("Lc0 embedded global init complete (v%s)",
             GetVersionStr().c_str());
  });
}

const lczero::OptionId kEmbeddedLogFileId{
    {.long_flag = "logfile",
     .uci_option = "LogFile",
     .help_text = "Write log to that file. Special value <stderr> to "
                  "output the log to the console.",
     .short_flag = 'l',
     .visibility = lczero::OptionId::kAlwaysVisible}};

struct Lc0EmbeddedSession {
  std::mutex in_mutex;
  std::condition_variable in_cv;
  std::deque<std::string> in_queue;
  bool in_closed = false;

  std::mutex out_mutex;
  std::condition_variable out_cv;
  std::deque<std::string> out_queue;
  bool out_closed = false;
  bool has_fatal_error = false;

  std::mutex err_mutex;
  std::string last_error;

  std::thread worker;

  void PushOutput(const std::string& line) {
    {
      std::lock_guard<std::mutex> lock(out_mutex);
      if (out_closed) return;
      out_queue.push_back(line);
    }
    out_cv.notify_one();
  }

  void SetError(const std::string& msg, bool fatal) {
    LC0_LOGE("Lc0 error (fatal=%d): %s", fatal ? 1 : 0, msg.c_str());
    {
      std::lock_guard<std::mutex> lock(err_mutex);
      last_error = msg;
    }
    if (fatal) {
      {
        std::lock_guard<std::mutex> lock(out_mutex);
        has_fatal_error = true;
        out_closed = true;
      }
      out_cv.notify_all();
    }
  }

  void CloseOutput() {
    {
      std::lock_guard<std::mutex> lock(out_mutex);
      out_closed = true;
    }
    out_cv.notify_all();
  }

  void RequestStop() {
    {
      std::lock_guard<std::mutex> lock(in_mutex);
      if (!in_closed) {
        in_queue.push_front("quit");
        in_queue.push_front("stop");
        in_closed = true;
      }
    }
    in_cv.notify_all();
    CloseOutput();
  }
};

class QueueUciResponder : public lczero::StringUciResponder {
 public:
  explicit QueueUciResponder(Lc0EmbeddedSession* session) : session_(session) {}

  void SendRawResponses(const std::vector<std::string>& responses) override {
    for (const auto& line : responses) {
      session_->PushOutput(line);
    }
  }

 private:
  Lc0EmbeddedSession* session_;
};

void RunEmbeddedWorker(Lc0EmbeddedSession* session) {
  try {
    using namespace lczero;

    SearchFactory* factory = nullptr;
#ifdef DEFAULT_SEARCH
    factory = SearchManager::Get()->GetFactoryByName(DEFAULT_SEARCH);
#endif
    if (!factory) {
      factory = SearchManager::Get()->GetFactoryByName("classic");
    }
    if (!factory) {
      session->SetError("Lc0 classic search factory not registered", true);
      return;
    }

    QueueUciResponder uci_responder(session);
    OptionsParser options_parser;
    options_parser.Add<StringOption>(kEmbeddedLogFileId);
    ConfigFile::PopulateOptions(&options_parser);
    Engine::PopulateOptions(&options_parser);
    factory->PopulateParams(&options_parser);
    uci_responder.PopulateParams(&options_parser);
    SharedBackendParams::Populate(&options_parser);

    const auto& options = options_parser.GetOptionsDict();

    Engine engine(*factory, options);
    UciLoop loop(&uci_responder, &options_parser, &engine);

    LC0_LOGI("Lc0 embedded worker loop started");

    while (true) {
      std::string line;
      {
        std::unique_lock<std::mutex> lock(session->in_mutex);
        session->in_cv.wait(lock, [&]() {
          return !session->in_queue.empty() || session->in_closed;
        });
        if (session->in_queue.empty()) {
          break;
        }
        line = std::move(session->in_queue.front());
        session->in_queue.pop_front();
      }

      try {
        if (!loop.ProcessLine(line)) {
          break;
        }
      } catch (const lczero::Exception& ex) {
        session->SetError(ex.what(), false);
        uci_responder.SendRawResponse(std::string("info string error ") + ex.what());
      } catch (const std::exception& ex) {
        session->SetError(ex.what(), false);
        uci_responder.SendRawResponse(std::string("info string error ") + ex.what());
      } catch (...) {
        session->SetError("Unknown C++ exception while processing UCI line", false);
        uci_responder.SendRawResponse("info string error Unknown C++ exception");
      }
    }

    LC0_LOGI("Lc0 embedded worker loop exiting cleanly");
    session->CloseOutput();
  } catch (const std::exception& ex) {
    session->SetError(ex.what(), true);
  } catch (...) {
    session->SetError("Unknown fatal C++ exception in Lc0 embedded worker", true);
  }
}

}  // namespace

extern "C" {

__attribute__((visibility("default")))
void* lc0_embedded_create(const char* working_dir) {
  try {
    EnsureGlobalInit();
    if (working_dir != nullptr && working_dir[0] != '\0') {
      lczero::SetEmbeddedCacheDirectory(working_dir);
    }
    auto session = std::make_unique<Lc0EmbeddedSession>();
    Lc0EmbeddedSession* raw = session.get();
    session->worker = std::thread(RunEmbeddedWorker, raw);
    return session.release();
  } catch (const std::exception& ex) {
    LC0_LOGE("lc0_embedded_create failed: %s", ex.what());
    return nullptr;
  } catch (...) {
    LC0_LOGE("lc0_embedded_create failed: unknown exception");
    return nullptr;
  }
}

__attribute__((visibility("default")))
int lc0_embedded_send_line(void* handle, const char* line) {
  if (handle == nullptr || line == nullptr) return -1;
  try {
    auto* session = static_cast<Lc0EmbeddedSession*>(handle);
    {
      std::lock_guard<std::mutex> lock(session->in_mutex);
      if (session->in_closed) return -1;
      session->in_queue.emplace_back(line);
    }
    session->in_cv.notify_one();
    return 0;
  } catch (...) {
    return -1;
  }
}

__attribute__((visibility("default")))
int lc0_embedded_read_line(void* handle, char* buf, size_t buf_len) {
  if (handle == nullptr || buf == nullptr || buf_len == 0) return -2;
  try {
    auto* session = static_cast<Lc0EmbeddedSession*>(handle);
    std::string line;
    {
      std::unique_lock<std::mutex> lock(session->out_mutex);
      session->out_cv.wait(lock, [&]() {
        return !session->out_queue.empty() || session->out_closed;
      });
      if (!session->out_queue.empty()) {
        line = std::move(session->out_queue.front());
        session->out_queue.pop_front();
      } else {
        buf[0] = '\0';
        return session->has_fatal_error ? -2 : -1;
      }
    }
    const size_t copy_len = line.size() < (buf_len - 1) ? line.size() : (buf_len - 1);
    if (copy_len > 0) {
      std::memcpy(buf, line.data(), copy_len);
    }
    buf[copy_len] = '\0';
    return static_cast<int>(copy_len);
  } catch (...) {
    buf[0] = '\0';
    return -2;
  }
}

__attribute__((visibility("default")))
void lc0_embedded_stop(void* handle) {
  if (handle == nullptr) return;
  try {
    auto* session = static_cast<Lc0EmbeddedSession*>(handle);
    session->RequestStop();
  } catch (...) {
  }
}

__attribute__((visibility("default")))
void lc0_embedded_destroy(void* handle) {
  if (handle == nullptr) return;
  try {
    auto* session = static_cast<Lc0EmbeddedSession*>(handle);
    session->RequestStop();
    if (session->worker.joinable()) {
      session->worker.join();
    }
    delete session;
  } catch (...) {
  }
}

__attribute__((visibility("default")))
int lc0_embedded_last_error(void* handle, char* buf, size_t buf_len) {
  if (handle == nullptr || buf == nullptr || buf_len == 0) return 0;
  try {
    auto* session = static_cast<Lc0EmbeddedSession*>(handle);
    std::string err;
    {
      std::lock_guard<std::mutex> lock(session->err_mutex);
      err = session->last_error;
    }
    const size_t copy_len = err.size() < (buf_len - 1) ? err.size() : (buf_len - 1);
    if (copy_len > 0) {
      std::memcpy(buf, err.data(), copy_len);
    }
    buf[copy_len] = '\0';
    return static_cast<int>(copy_len);
  } catch (...) {
    buf[0] = '\0';
    return 0;
  }
}

}  // extern "C"

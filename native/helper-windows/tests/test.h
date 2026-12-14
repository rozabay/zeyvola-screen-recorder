// A very small test runner for the helper's C code: no framework, no C library headers, so the
// same tests build for the host (macOS, Linux: libc's write) and for Windows without a C runtime
// (WriteFile), exactly like the helper itself. Include after win-api.h.
//
//   static void some_test(void) { CHECK(x == 1); CHECK_INT(f(), 42); CHECK_STR(line.buf, "…"); }
//   int main(void) { RUN(some_test); return test_summary(); }
//
// Prints one line per test ("ok" or "FAIL" with the failing checks), then a summary; the exit
// code is the number of failed tests (0: all passed).
#ifndef ZEYVOLA_TEST_H
#define ZEYVOLA_TEST_H

#ifdef _WIN32
static void test_write(const char *s, int n) {
    DWORD done;
    WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), s, (DWORD)n, &done, NULL);
}
#else
long write(int fd, const void *buf, size_t n);
static void test_write(const char *s, int n) { (void)!write(1, s, (size_t)n); }
#endif

static int test_len(const char *s) { int n = 0; while (s && s[n]) n++; return n; }
static void test_print(const char *s) { test_write(s, test_len(s)); }

static void test_print_int(long long v) {
    char t[24]; int n = 0;
    unsigned long long u = v < 0 ? 0ULL - (unsigned long long)v : (unsigned long long)v;
    do { t[n++] = (char)('0' + u % 10); u /= 10; } while (u);
    if (v < 0) test_print("-");
    while (n) test_write(&t[--n], 1);
}

static int test_passed, test_failed, test_current_failures;

static void test_fail_at(const char *file, int line, const char *what) {
    test_current_failures++;
    test_print("    ");
    test_print(file);
    test_print(":");
    test_print_int(line);
    test_print(": ");
    test_print(what);
    test_print("\n");
}

static int test_streq(const char *a, const char *b) {
    if (!a || !b) return a == b;
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}

#define CHECK(cond) do { if (!(cond)) test_fail_at(__FILE__, __LINE__, #cond); } while (0)

#define CHECK_INT(actual, expected) do { \
    long long test_a_ = (long long)(actual), test_e_ = (long long)(expected); \
    if (test_a_ != test_e_) { \
        test_fail_at(__FILE__, __LINE__, #actual " == " #expected); \
        test_print("      got "); test_print_int(test_a_); test_print(", expected "); test_print_int(test_e_); test_print("\n"); \
    } } while (0)

#define CHECK_STR(actual, expected) do { \
    const char *test_a_ = (actual), *test_e_ = (expected); \
    if (!test_streq(test_a_, test_e_)) { \
        test_fail_at(__FILE__, __LINE__, #actual " == " #expected); \
        test_print("      got      "); test_print(test_a_ ? test_a_ : "(null)"); test_print("\n"); \
        test_print("      expected "); test_print(test_e_ ? test_e_ : "(null)"); test_print("\n"); \
    } } while (0)

static void test_run(const char *name, void (*fn)(void)) {
    test_current_failures = 0;
    fn();
    if (test_current_failures) { test_failed++; test_print("FAIL "); }
    else { test_passed++; test_print("ok   "); }
    test_print(name);
    test_print("\n");
}

#define RUN(fn) test_run(#fn, fn)

static int test_summary(void) {
    test_print_int(test_passed);
    test_print(" passed, ");
    test_print_int(test_failed);
    test_print(" failed\n");
    return test_failed;
}

#endif

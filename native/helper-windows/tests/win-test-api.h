// Windows declarations only the tests use (process start, pipes, files), in the style of
// ../win-api.h: written for this project from Microsoft's documentation, x64 only.
#ifndef ZEYVOLA_WIN_TEST_API_H
#define ZEYVOLA_WIN_TEST_API_H

#define STD_ERROR_HANDLE ((DWORD)-12)
#define GENERIC_READ 0x80000000u
#define FILE_SHARE_READ 0x1u
#define OPEN_EXISTING 3u
#define HANDLE_FLAG_INHERIT 0x1u
#define STARTF_USESTDHANDLES 0x100u
#define WAIT_OBJECT_0 0u
#define WAIT_TIMEOUT 0x102u
#define INVALID_FILE_ATTRIBUTES 0xFFFFFFFFu

typedef struct { DWORD nLength; void *lpSecurityDescriptor; BOOL bInheritHandle; } SECURITY_ATTRIBUTES;
typedef struct {
    DWORD cb;
    WCHAR *lpReserved, *lpDesktop, *lpTitle;
    DWORD dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    WORD wShowWindow, cbReserved2;
    BYTE *lpReserved2;
    HANDLE hStdInput, hStdOutput, hStdError;
} STARTUPINFOW;
typedef struct { HANDLE hProcess, hThread; DWORD dwProcessId, dwThreadId; } PROCESS_INFORMATION;

BOOL CreatePipe(HANDLE *read, HANDLE *write, SECURITY_ATTRIBUTES *attributes, DWORD size);
BOOL CreateProcessW(const WCHAR *app, WCHAR *cmdline, SECURITY_ATTRIBUTES *process, SECURITY_ATTRIBUTES *thread, BOOL inherit,
                    DWORD flags, void *environment, const WCHAR *cwd, STARTUPINFOW *startup, PROCESS_INFORMATION *info);
BOOL GetExitCodeProcess(HANDLE process, DWORD *code);
DWORD GetCurrentProcessId(void);
DWORD GetFileAttributesW(const WCHAR *name);
BOOL GetFileSizeEx(HANDLE file, LONGLONG *size);
DWORD GetTempPathW(DWORD size, WCHAR *buffer);
BOOL PeekNamedPipe(HANDLE pipe, void *buffer, DWORD size, DWORD *read, DWORD *available, DWORD *left);
BOOL SetHandleInformation(HANDLE h, DWORD mask, DWORD flags);
void Sleep(DWORD ms);
BOOL TerminateProcess(HANDLE process, UINT code);
DWORD WaitForSingleObject(HANDLE h, DWORD ms);

#endif

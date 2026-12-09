// Runs a command on Linux and reports what it cost on stderr, after the command's own output: wall
// time, CPU time, peak resident size, peak anonymous resident size, and the most the free space of
// TMPDIR's filesystem fell. The kernel keeps a peak of the first size only, so the other two are
// sampled every millisecond. Anonymous pages are the ones no file backs: low memory mode moves
// polynomials out of them into files, which the third number counts.
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/statvfs.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static long anonymous_kb(pid_t pid)
{
    char path[64];
    snprintf(path, sizeof path, "/proc/%d/status", (int)pid);
    FILE* status = fopen(path, "r");
    if (status == NULL) {
        return 0;
    }
    char line[256];
    long kb = 0;
    while (fgets(line, sizeof line, status) != NULL && sscanf(line, "RssAnon: %ld kB", &kb) != 1) {
    }
    fclose(status);
    return kb;
}

static unsigned long long free_bytes(const char* dir)
{
    struct statvfs fs;
    return statvfs(dir, &fs) == 0 ? (unsigned long long)fs.f_bavail * fs.f_frsize : 0;
}

static double seconds(struct timeval t)
{
    return (double)t.tv_sec + (double)t.tv_usec / 1e6;
}

int main(int argc, char** argv)
{
    if (argc < 2) {
        fprintf(stderr, "usage: measure <program> [argument...]\n");
        return 2;
    }
    const char* tmp = getenv("TMPDIR") != NULL ? getenv("TMPDIR") : "/tmp";
    const unsigned long long free_before = free_bytes(tmp);
    struct timespec start;
    struct timespec end;
    clock_gettime(CLOCK_MONOTONIC, &start);
    const pid_t pid = fork();
    if (pid == 0) {
        execv(argv[1], argv + 1);
        perror(argv[1]);
        _exit(127);
    }
    long peak_anonymous_kb = 0;
    unsigned long long least_free = free_before;
    int status = 0;
    struct rusage usage;
    while (wait4(pid, &status, WNOHANG, &usage) == 0) {
        const long kb = anonymous_kb(pid);
        peak_anonymous_kb = kb > peak_anonymous_kb ? kb : peak_anonymous_kb;
        const unsigned long long now_free = free_bytes(tmp);
        least_free = now_free < least_free ? now_free : least_free;
        usleep(1000);
    }
    clock_gettime(CLOCK_MONOTONIC, &end);
    fprintf(stderr,
            "%.3f real\n%.3f cpu\n%ld peak resident kB\n%ld peak anonymous kB\n%llu peak disk kB\n",
            (double)(end.tv_sec - start.tv_sec) + (double)(end.tv_nsec - start.tv_nsec) / 1e9,
            seconds(usage.ru_utime) + seconds(usage.ru_stime),
            usage.ru_maxrss,
            peak_anonymous_kb,
            (free_before - least_free) / 1024);
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}

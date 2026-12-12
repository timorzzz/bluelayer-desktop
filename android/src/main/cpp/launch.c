#include <jni.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

/* Pass only the established VPN fd to the new process. Never run Java in the forked child. */
JNIEXPORT jint JNICALL Java_com_bluelayer_account_CoreProcess_spawn(JNIEnv *env, jclass cls,
    jstring binary, jstring directory, jstring config, jint tun, jstring protectSocket) {
    const char *exe = (*env)->GetStringUTFChars(env, binary, NULL);
    const char *dir = (*env)->GetStringUTFChars(env, directory, NULL);
    const char *file = (*env)->GetStringUTFChars(env, config, NULL);
    const char *protect = protectSocket ? (*env)->GetStringUTFChars(env, protectSocket, NULL) : NULL;
    pid_t parent = getpid(), pid = -1;
    if (exe && dir && file && (!protectSocket || protect)) pid = fork();
    if (pid == 0) {
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) _exit(126);
        if (tun >= 0 && (dup2(tun, 3) < 0 || fcntl(3, F_SETFD, 0) < 0)) _exit(126);
        int nullfd = open("/dev/null", O_RDWR);
        if (nullfd >= 0) { for (int i=0; i<3; i++) dup2(nullfd, i); if (nullfd>3) close(nullfd); }
        if (protect) execl(exe, "mihomo", "-d", dir, "-f", file, "-bluelayer-protect", protect, (char *)NULL);
        else execl(exe, "mihomo", "-d", dir, "-f", file, (char *)NULL);
        _exit(127);
    }
    if (protect) (*env)->ReleaseStringUTFChars(env, protectSocket, protect);
    if (file) (*env)->ReleaseStringUTFChars(env, config, file);
    if (dir) (*env)->ReleaseStringUTFChars(env, directory, dir);
    if (exe) (*env)->ReleaseStringUTFChars(env, binary, exe);
    return pid;
}
JNIEXPORT jint JNICALL Java_com_bluelayer_account_CoreProcess_reap(JNIEnv *env,jclass cls,jint pid,jboolean wait) {
    int status = 0;
    pid_t value;
    do {value = waitpid(pid, &status, wait ? 0 : WNOHANG);} while (value < 0 && errno == EINTR);
    return value == 0 ? 0 : 1;
}
JNIEXPORT void JNICALL Java_com_bluelayer_account_CoreProcess_terminate(JNIEnv *env,jclass cls,jint pid){
    if(pid>0) kill(pid,SIGKILL);
}

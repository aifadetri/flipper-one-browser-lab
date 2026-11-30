/* SPDX-License-Identifier: MIT */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <pwd.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define APPS "/home/user/Apps"
#define LIMIT (64u*1024u*1024u)
#define MAX_PAYLOAD 3050
#define MAX_NAME 160
#define HEADER 12

/* F1AP + frame type + reserved + little-endian payload length + request ID.
 * Every reply fits on one line. Browser waits for each response before the
 * next frame, so a partially consumed virtqueue cannot lose a file sector. */
static int port, directory, temp = -1;
static uint32_t active, total, received;
static char filename[MAX_NAME+1], pending[80], hex_digest[65];
static bool diagnostic;
static unsigned u16(const unsigned char *b) { return b[0] | (unsigned)b[1]<<8; }
static uint32_t u32(const unsigned char *b) { return u16(b) | (uint32_t)u16(b+2)<<16; }
static int fullio(int fd, void *buf, size_t len, bool write_mode) {
    size_t done=0;
    while(done<len) {
        ssize_t n=write_mode ? write(fd,(char*)buf+done,len-done) : read(fd,(char*)buf+done,len-done);
        if(n<0 && errno==EINTR) continue;
        if(n<=0) return -1;
        done+=(size_t)n;
    }
    return 0;
}
static void reply(uint32_t id, const char *status, uint32_t value) {
    char line[96]; int n=snprintf(line,sizeof(line),"F1AP %u %s %u\n",id,status,value);
    fullio(port,line,(size_t)n,true);
}
static void discard(void) {
    if(temp>=0) close(temp);
    if(pending[0]) unlinkat(directory,pending,0);
    temp=-1; active=0; received=0; pending[0]=0;
}
static bool valid_name(const unsigned char *s,size_t n) {
    if(n==0||n>MAX_NAME||s[0]=='.'||s[0]=='-'||s[0]==' '||s[n-1]==' ')return false;
    for(size_t i=0;i<n;i++) if(s[i]<32||s[i]==127||s[i]=='/'||s[i]=='\\')return false;
    return true;
}
static bool matching_hash(void) {
    int result[2],status=0; char hash[64];
    if(lseek(temp,0,SEEK_SET)<0||pipe2(result,O_CLOEXEC)<0)return false;
    pid_t pid=fork();
    if(pid==0){
        if(dup2(temp,STDIN_FILENO)<0 || dup2(result[1],STDOUT_FILENO)<0)_exit(127);
        close(result[0]);close(result[1]);
        execl("/usr/bin/sha256sum","sha256sum",(char*)NULL);
        execl("/bin/sha256sum","sha256sum",(char*)NULL);
        _exit(127);
    }
    close(result[1]);bool ok=pid>0 && fullio(result[0],hash,sizeof(hash),false)==0;
    close(result[0]);if(pid>0)while(waitpid(pid,&status,0)<0&&errno==EINTR){}
    return ok&&WIFEXITED(status)&&WEXITSTATUS(status)==0&&!memcmp(hash,hex_digest,sizeof(hash));
}
static void begin_file(uint32_t id,const unsigned char *data,size_t n) {
    if(n<=36||!id||!u32(data)||u32(data)>LIMIT||!valid_name(data+36,n-36)){reply(id,"INVALID",0);return;}
    discard();memcpy(filename,data+36,n-36);filename[n-36]=0;
    static const char digits[]="0123456789abcdef";
    for(unsigned i=0;i<32;i++){hex_digest[2*i]=digits[data[4+i]>>4];hex_digest[2*i+1]=digits[data[4+i]&15];}
    snprintf(pending,sizeof(pending),".flipper-stage-%08x-XXXXXX",id);
    char absolute[160];snprintf(absolute,sizeof(absolute),APPS "/%s",pending);
    temp=mkostemp(absolute,O_CLOEXEC);
    if(temp<0){pending[0]=0;reply(id,"WRITE_ERROR",0);return;}
    strcpy(pending,strrchr(absolute,'/')+1);active=id;total=u32(data);reply(id,"BEGIN",0);
}
static void chunk(uint32_t id,const unsigned char *data,size_t n) {
    if(temp<0||id!=active||n<=4){reply(id,"NO_TRANSFER",0);return;}
    uint32_t offset=u32(data); unsigned length=(unsigned)(n-4);
    if(offset!=received||length>total-received){reply(id,"OFFSET",received);return;}
    if(fullio(temp,(void*)(data+4),length,true)<0){discard();reply(id,"WRITE_ERROR",0);return;}
    received+=length;reply(id,"CHUNK",received);
}
static void finish_file(uint32_t id) {
    if(temp<0||id!=active){reply(id,"NO_TRANSFER",0);return;}
    if(received!=total||!matching_hash()){discard();reply(id,"HASH_ERROR",0);return;}
    if(fchmod(temp,0755)<0||fsync(temp)<0||renameat(directory,pending,directory,filename)<0){discard();reply(id,"WRITE_ERROR",0);return;}
    pending[0]=0;int sync_error=fsync(directory);discard();reply(id,sync_error==0?"SAVED":"SYNC_ERROR",total);
}
static void open_app(uint32_t id,const unsigned char *data,size_t n) {
    struct stat st;char path[sizeof(APPS)+MAX_NAME+2];
    if(!valid_name(data,n)){reply(id,"INVALID",0);return;}
    snprintf(path,sizeof(path),APPS "/%.*s",(int)n,data);
    if(lstat(path,&st)||!S_ISREG(st.st_mode)){reply(id,"NOT_FOUND",0);return;}
    if(diagnostic){reply(id,"NO_LAUNCHER",0);return;}
    pid_t pid=fork();int status=0;
    if(pid==0){alarm(10);execl("/usr/bin/flipctl","flipctl","open",path,(char*)NULL);execl("/usr/local/bin/flipctl","flipctl","open",path,(char*)NULL);_exit(127);}
    if(pid<0){reply(id,"LAUNCH_ERROR",0);return;}
    while(waitpid(pid,&status,0)<0&&errno==EINTR){}
    unsigned code=WIFEXITED(status)?(unsigned)WEXITSTATUS(status):128;
    const char *result=code==0?"OPENED":code==1?"REFUSED":code==2?"NOT_RUNNING":code==127?"NO_LAUNCHER":"LAUNCH_ERROR";
    reply(id,result,code);
}
static int open_port(void) {
    int fd=open("/dev/virtio-ports/org.v86.port1",O_RDWR|O_CLOEXEC);
    for(int i=0;fd<0&&i<16;i++){char path[64];snprintf(path,sizeof(path),"/dev/vport%dp1",i);fd=open(path,O_RDWR|O_CLOEXEC);}
    return fd;
}
static void owned_directory(const char *path,uid_t uid,gid_t gid) {
    if(mkdir(path,0755)==0 && chown(path,uid,gid)<0){perror(path);exit(1);}
}
int main(int argc,char **argv) {
    diagnostic=argc>1&&!strcmp(argv[1],"--diagnostic");
    while((port=open_port())<0)sleep(1);
    struct passwd *pw=getpwnam("user");uid_t uid=pw?pw->pw_uid:1000;gid_t gid=pw?pw->pw_gid:1000;
    if(geteuid()==0){mkdir("/home",0755);owned_directory("/home/user",uid,gid);owned_directory(APPS,uid,gid);if(setgroups(0,NULL)||setgid(gid)||setuid(uid))return 1;}
    directory=open(APPS,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);if(directory<0){perror(APPS);return 1;}
    char runtime[48];snprintf(runtime,sizeof(runtime),"/run/user/%u",(unsigned)uid);setenv("XDG_RUNTIME_DIR",runtime,1);setenv("HOME","/home/user",1);
    unsigned char header[HEADER],data[MAX_PAYLOAD];
    while(fullio(port,header,sizeof(header),false)==0){
        size_t n=u16(header+6);uint32_t id=u32(header+8);
        if(memcmp(header,"F1AP",4)||header[5]||n>MAX_PAYLOAD||fullio(port,data,n,false)<0)break;
        switch(header[4]){
        case 'H':reply(id,diagnostic?"DIAGNOSTIC":"FIRMWARE",LIMIT);break;
        case 'B':begin_file(id,data,n);break;
        case 'D':chunk(id,data,n);break;
        case 'F':finish_file(id);break;
        case 'O':open_app(id,data,n);break;
        case 'C':if(id==active)discard();reply(id,"CANCELLED",0);break;
        default:reply(id,"INVALID",0);break;
        }
    }
    discard();return 0;
}

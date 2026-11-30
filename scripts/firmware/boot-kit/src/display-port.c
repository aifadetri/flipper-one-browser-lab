/* SPDX-License-Identifier: MIT */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <grp.h>
#include <sys/time.h>
#include <unistd.h>
enum {W=256,H=144,HEADER=12};
static uint8_t data[8+W*H];
static const char *keys[]={"up","down","left","right","ok","back","appsw","view","power","edit","run","esc","ptt"};
static unsigned le16(const uint8_t *p){return p[0]|(p[1]<<8);}
static int transfer(int fd,void *buffer,size_t n,int writing){
    unsigned char *p=buffer;
    while(n){ssize_t x=writing?write(fd,p,n):read(fd,p,n);if(x<0&&errno==EINTR)continue;if(x<=0)return -1;p+=x;n-=x;}return 0;
}
static int loopback(int port){int fd=socket(AF_INET,SOCK_STREAM|SOCK_CLOEXEC,0);
    if(fd<0)return -1;
    struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(port),.sin_addr={.s_addr=htonl(INADDR_LOOPBACK)}};
    struct timeval t={.tv_sec=3};setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&t,sizeof(t));setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&t,sizeof(t));
    if(connect(fd,(struct sockaddr*)&a,sizeof(a))==0)return fd;close(fd);return -1;
}
static int headers(int fd){
    char h[4096];size_t i=0;
    for(;i<sizeof(h)-1;i++){if(transfer(fd,h+i,1,0))return -1;if(i>=3&&!memcmp(h+i-3,"\r\n\r\n",4))break;}
    h[i+1<sizeof(h)?i+1:sizeof(h)-1]=0;
    return (!strncmp(h,"HTTP/1.1 200 ",13)||!strncmp(h,"HTTP/1.0 200 ",13))?0:-1;
}
static int framedata(int fd){
    for(int i=0;i<3;i++){
        size_t len=0;unsigned digits=0;char c;
        do {
            if(transfer(fd,&c,1,0))return -1;
            if(c=='\r')break;
            int k=c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?10+c-'a':c>='A'&&c<='F'?10+c-'A':-1;
            if(k<0||++digits>8)return -1;len=len*16+(unsigned)k;
        }while(1);
        if(!digits||transfer(fd,&c,1,0)||c!='\n'||len<8||len>sizeof(data))return -1;
        if(transfer(fd,data,len,0))return -1;char end[2];
        if(transfer(fd,end,2,0)||memcmp(end,"\r\n",2))return -1;
        unsigned x=le16(data),y=le16(data+2),w=le16(data+4),h=le16(data+6);
        if(len!=8+w*h)return -1;if(!w||!h)continue;
        if(w>W||h>H||x+w>W||y+h>H)return -1;
        return (int)len;
    }return -1;
}
static void answer(int port,uint8_t hdr[HEADER],int success,int bytes){
    hdr[5]=success?0:1;hdr[6]=bytes&255;hdr[7]=bytes>>8;
    transfer(port,hdr,HEADER,1);if(bytes>0)transfer(port,data,(size_t)bytes,1);
}
static int guest_control(const char *program,const char *arg,const char *more){
    pid_t child=fork();
    if(child<0)return -1;
    if(child==0){
        alarm(45);
        execl(program,program,arg,more,(char *)0);
        _exit(127);
    }
    int status;
    while(waitpid(child,&status,0)<0){if(errno!=EINTR)return -1;}
    return WIFEXITED(status)&&WEXITSTATUS(status)==0?0:-1;
}
/* The official gauge listener subscribes to KOBJECT_UEVENT multicast group 1.
 * Build messages from our fixed, root-owned guest supply files. */
static int notify_supply(const char *name){
    char path[128],message[1024];
    snprintf(path,sizeof(path),"/run/flipper-lab/power_supply/%s/uevent",name);
    int length=snprintf(message,sizeof(message),
        "change@/devices/virtual/power_supply/%s%cACTION=change%cDEVPATH=/devices/virtual/power_supply/%s%cSUBSYSTEM=power_supply%c",
        name,0,0,name,0,0);
    if(length<0||(size_t)length>=sizeof(message))return -1;
    int file=open(path,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);
    if(file<0)return -1;
    ssize_t n=read(file,message+length,sizeof(message)-(size_t)length-1);close(file);
    if(n<=0)return -1;
    for(size_t i=(size_t)length;i<(size_t)length+(size_t)n;i++)if(message[i]=='\n')message[i]=0;
    size_t size=(size_t)length+(size_t)n;
    if(message[size-1])message[size++]=0;
    int fd=socket(AF_NETLINK,SOCK_DGRAM|SOCK_CLOEXEC,15);
    if(fd<0)return -1;
    struct {sa_family_t family;unsigned short reserved;uint32_t pid,groups;} destination={.family=AF_NETLINK,.groups=1};
    ssize_t sent=sendto(fd,message,size,0,(struct sockaddr *)&destination,sizeof(destination));
    int ok=sent==(ssize_t)size||(sent<0&&errno==ESRCH);
    close(fd);return ok?0:-1;
}
static int set_power(unsigned level,unsigned charging){
    if(level>100||charging>1)return -1;
    char number[4];
    snprintf(number,sizeof(number),"%u",level);
    if(guest_control("/run/flipper-ui/power",number,charging?"1":"0"))return -1;
    if(notify_supply("BAT0")||notify_supply("USB"))return -1;
    return 0;
}
static int select_display(unsigned mode){
    if(mode>2)return -1;
    const char *name=mode==0?"off\n":mode==1?"hdmi\n":"usb-c\n";
    if(access("/run/stock-desktop/Xtigervnc",X_OK)){
        if(mode!=0)return -1;
    } else {
        pid_t pid=fork();
        if(pid<0)return -1;
        if(pid==0){
            alarm(15);
            if(setgroups(0,NULL)||setgid(1000)||setuid(1000))_exit(120);
            setenv("DISPLAY",":1",1);setenv("HOME","/home/user",1);
            if(mode==0)execl("/usr/bin/xrandr","xrandr","--fb","960x540","--output","VNC-0","--off",(char*)0);
            else execl("/usr/bin/xrandr","xrandr","--fb","960x540","--output","VNC-0","--mode","960x540",(char*)0);
            _exit(127);
        }
        int st=0;while(waitpid(pid,&st,0)<0){if(errno!=EINTR)return -1;}
        if(!WIFEXITED(st)||WEXITSTATUS(st)!=0)return -1;
    }
    if(mkdir("/run/flipper-lab",0755)&&errno!=EEXIST)return -1;
    int fd=open("/run/flipper-lab/.display-tmp",O_WRONLY|O_CREAT|O_TRUNC|O_NOFOLLOW|O_CLOEXEC,0644);
    if(fd<0)return -1;
    int err=transfer(fd,(void *)name,strlen(name),1);close(fd);
    if(err)return -1;return rename("/run/flipper-lab/.display-tmp","/run/flipper-lab/display");
}
int main(void){
    signal(SIGPIPE,SIG_IGN);int port=-1;
    while(port<0){for(int i=0;i<8&&port<0;i++){char path[48];snprintf(path,sizeof(path),"/dev/vport%dp2",i);port=open(path,O_RDWR|O_CLOEXEC);}if(port<0)sleep(1);}
    for(;;){
        uint8_t h[HEADER];if(transfer(port,h,sizeof(h),0)){sleep(1);continue;}
        if(memcmp(h,"F1DP",4))continue;
        int op=h[4];
        if(op==6){answer(port,h,set_power(h[5],h[6])==0,0);continue;}
        if(op==7){int ok=h[5]<2&&guest_control("/run/flipper-ui/ethernet",h[5]?"1":"0",NULL)==0;answer(port,h,ok,0);continue;}
        if(op==5){sync();answer(port,h,1,0);continue;}
        if(op==3){int ok=select_display(h[5])==0;answer(port,h,ok,0);continue;}
        if(op==4){
            char b[12]={0};int f=open("/run/flipper-lab/display",O_RDONLY|O_CLOEXEC|O_NOFOLLOW);
            int n=f<0?-1:(int)read(f,b,sizeof(b)-1);if(f>=0)close(f);
            if(n>0)memcpy(data,b,(size_t)n);
            answer(port,h,n>0,n>0?n:0);continue;
        }
        int fd=loopback(8899);
        if(fd<0){answer(port,h,0,0);continue;}
        int success=0,count=0;
        if(op==1){
            char req[]="GET /stream HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n";
            if(!transfer(fd,req,sizeof(req)-1,1)&&!headers(fd)){int n=framedata(fd);if(n>0){count=n;success=1;}}
        }else if(op==2&&h[5]<sizeof(keys)/sizeof(keys[0])&&h[6]<2){
            char body[80],req[256];int len=snprintf(body,sizeof(body),"{\"key\":\"%s\",\"down\":%s}",keys[h[5]],h[6]?"true":"false");
            int n=snprintf(req,sizeof(req),"POST /input HTTP/1.0\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",len,body);
            if(!transfer(fd,req,(size_t)n,1)){/* POST /input replies with 204 No Content. */
                char status[16]={0};success=!transfer(fd,status,12,0)&&!memcmp(status,"HTTP/1.",7)&&status[9]=='2';
            }
        }
        close(fd);answer(port,h,success,count);
    }
}

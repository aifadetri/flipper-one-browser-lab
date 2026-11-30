/* SPDX-License-Identifier: MIT */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
enum {OPEN=1,DATA=2,CLOSE=3,OPENED=4,ACK=5,MAX_DATA=2048};
static int complete(int fd,void *data,size_t len,bool writing){
    char *p=data;while(len){ssize_t n=writing?write(fd,p,len):read(fd,p,len);if(n<0&&errno==EINTR)continue;if(n<=0)return -1;p+=n;len-=n;}return 0;
}
static int reply(int port,int op,unsigned char *data,size_t n){
    unsigned char head[8]={'F','1','V','N',(unsigned char)op,0,(unsigned char)(n&255),(unsigned char)(n>>8)};
    return complete(port,head,8,true)||(n&&complete(port,data,n,true));
}
static int connect_vnc(void){
    int fd=socket(AF_INET,SOCK_STREAM|SOCK_CLOEXEC,0);if(fd<0)return -1;
    struct timeval t={.tv_sec=5};setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&t,sizeof(t));
    struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(5900),.sin_addr={.s_addr=htonl(INADDR_LOOPBACK)}};
    if(connect(fd,(struct sockaddr*)&a,sizeof(a))==0)return fd;close(fd);return -1;
}
int main(void){
    signal(SIGPIPE,SIG_IGN);int port=-1,net=-1;
    while(port<0){for(int i=0;i<8&&port<0;i++){char name[35];snprintf(name,sizeof(name),"/dev/vport%dp3",i);port=open(name,O_RDWR|O_CLOEXEC);}if(port<0)sleep(1);}
    unsigned char b[32768],head[8];
    for(;;){
        struct pollfd polls[2]={{port,POLLIN,0},{net,POLLIN,0}};
        if(poll(polls,2,-1)<0){if(errno==EINTR)continue;break;}
        if(polls[0].revents&POLLIN){
            if(complete(port,head,8,false)){sleep(1);continue;}
            if(memcmp(head,"F1VN",4))continue;
            unsigned n=head[6]|(unsigned)head[7]<<8;int op=head[4];
            if(n>MAX_DATA)break;
            if(n&&complete(port,b,n,false))break;
            if(op==OPEN){
                /* A retry may already be queued when the browser receives OPENED. */
                if(net<0)net=connect_vnc();
                reply(port,net>=0?OPENED:CLOSE,NULL,0);
                continue;
            }
            if(op==CLOSE){if(net>=0)close(net);net=-1;continue;}
            if(op==DATA){
                if(net>=0&&!complete(net,b,n,true))reply(port,ACK,NULL,0);
                else{if(net>=0)close(net);net=-1;reply(port,CLOSE,NULL,0);}
            }
        }
        if(net>=0&&polls[1].fd==net&&polls[1].revents&(POLLIN|POLLHUP|POLLERR)){
            ssize_t n=read(net,b,sizeof(b));
            if(n>0){if(reply(port,DATA,b,(size_t)n))break;}
            else if(n<=0&&errno!=EINTR){close(net);net=-1;reply(port,CLOSE,NULL,0);}
        }
    }
    if(net>=0)close(net);close(port);
}

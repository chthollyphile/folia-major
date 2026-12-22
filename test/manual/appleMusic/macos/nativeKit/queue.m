// Music's Up Next table, including non-visible rows. Runs on a worker thread.
// Do not use the current playlist's database order as an approximation.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <unistd.h>
#include <pthread.h>
#include <libproc.h>
#include <string.h>
#ifndef QUEUE_FIXTURE
#include <node_api.h>
#endif
#define AX(e) ((__bridge AXUIElementRef)(e))
#define ERR(c) @{@"error":(c)}
// Budget starts at submission, including libuv queue time. Scope timeouts
// to the exact AX object. No process-wide changes to Electron accessibility.
static _Thread_local double stopAt;
static double uptime(void){return NSProcessInfo.processInfo.systemUptime;}
static void stopAX(void){
 @throw [NSException exceptionWithName:@"MusicAXTimeout" reason:nil userInfo:nil];
}
static void prepare(id e,double cap){
 double left=stopAt-uptime();
 if(left<0.005||AXUIElementSetMessagingTimeout(AX(e),(float)MIN(cap,left))!=kAXErrorSuccess)stopAX();
 if(uptime()>=stopAt)stopAX();
}
static AXError perform(id e,CFStringRef action){
 prepare(e,0.25);
 return AXUIElementPerformAction(AX(e),action);
}
static id attr(id e,NSString *key){
 if(!e)return nil;
 prepare(e,0.4);
 CFTypeRef v=NULL;
 AXError status=AXUIElementCopyAttributeValue(AX(e),(__bridge CFStringRef)key,&v);
 if(status==kAXErrorCannotComplete)
   @throw [NSException exceptionWithName:@"MusicAXTimeout" reason:nil userInfo:@{@"slowRead":@YES}];
 if(status!=kAXErrorSuccess)return nil;
 return CFBridgingRelease(v);
}
static NSArray *children(id e){return attr(e,@"AXChildren")?:@[];}
static NSString *ident(id e){return attr(e,@"AXIdentifier")?:@"";}
static NSString *text(id e){
 id s=attr(e,@"AXValue");
 if(![s isKindOfClass:NSString.class])s=attr(e,@"AXTitle");
 return [s isKindOfClass:NSString.class]?s:@"";
}
static BOOL closedSwitch(id button){
 if(!button)return NO;
 NSString *role=attr(button,@"AXRole");
 if(![role isEqual:@"AXCheckBox"]&&![role isEqual:@"AXSwitch"]&&
    !([role isEqual:@"AXButton"]&&[attr(button,@"AXSubrole") isEqual:@"AXSwitch"]))return NO;
 if(![attr(button,@"AXEnabled") boolValue])return NO;
 id value=attr(button,@"AXValue");
 return [value isKindOfClass:NSNumber.class]&&[value isEqualToNumber:@0];
}
static id locate(id e,BOOL inside,int depth,int *remaining,NSMutableDictionary *controls){
 if(!e||depth>16||--*remaining<0)return nil;
 NSString *kind=attr(e,@"AXRole");
 if([kind isEqual:@"AXTable"]||[kind isEqual:@"AXOutline"])return inside?e:nil;
 if([@[@"AXRow",@"AXWebArea",@"AXGrid",@"AXList",@"AXStaticText",@"AXImage",@"AXMenu"] containsObject:kind])return nil;
 NSString *key=ident(e);
 if([key isEqual:@"Music.miniPlayer.queueButton"]||[key isEqual:@"Music.nowPlaying.footerButton.queue"]||[key isEqual:@"upNextButton"]||[key isEqual:@"upNextBtn"])controls[@"button"]=e;
 if([kind isEqual:@"AXButton"]||[kind isEqual:@"AXCheckBox"]||[kind isEqual:@"AXSwitch"])return nil;
 BOOL queue=inside||[key isEqual:@"headerContainer"]||[key.lowercaseString containsString:@"upnext"]||[key.lowercaseString containsString:@"playqueue"];
 for(id child in children(e)){
   id table=locate(child,queue,depth+1,remaining,controls);
   if(table)return table;
 }
 return nil;
}
static id findTable(id app,NSMutableDictionary *controls){
 for(id w in attr(app,@"AXWindows")){
  int cap=320;
  id table=locate(w,NO,0,&cap,controls);
  if(table)return table;
 }
 return nil;
}
static NSArray *parts(id row){return children(children(row).firstObject);}
static BOOL hasAction(id row){
 CFArrayRef a=NULL;
 if(!row)return NO;
 prepare(row,0.4);
 AXError status=AXUIElementCopyActionNames(AX(row),&a);
 if(status==kAXErrorCannotComplete)stopAX();
 if(status!=kAXErrorSuccess||!a)return NO;
 BOOL result=CFArrayGetCount(a)>0;
 CFRelease(a);return result;
}
static BOOL isHeader(NSArray *v){
 if(v.count<2)return NO;
 NSString *key=ident(v.lastObject);
 return [key isEqual:@"action"]||[key isEqual:@"from"];
}
static BOOL isHistory(NSString *value){
 return [@[@"历史记录",@"歷史記錄",@"歷史紀錄",@"History",@"播放历史",@"播放記錄",@"Recently Played"] containsObject:value];
}
static NSDictionary *item(NSArray *v,NSInteger index){
 if(v.count<3)return nil;
 NSString *title=text(v.firstObject), *by=text(v[1]);
 if(!title.length||![ident(v.lastObject) isEqual:@"actionButton"])return nil;
 return @{@"index":@(index),@"title":title,@"by":by};
}
static BOOL matches(NSArray *v,NSDictionary *request){
 return v.count>=3&&[ident(v.lastObject) isEqual:@"actionButton"]&&
   [text(v.firstObject) isEqual:request[@"title"]]&&[text(v[1]) isEqual:request[@"by"]];
}
static id buttonMenu(id button){
 for(id candidate in children(button))
   if([attr(candidate,@"AXRole") isEqual:@"AXMenu"])return candidate;
 return nil;
}
// Only consider a detached menu for cancellation. Never select an action
// from a menu that cannot be attributed directly to the target row.
static id queueMenu(id app){
 id focused=attr(app,@"AXFocusedUIElement");
 if([attr(focused,@"AXRole") isEqual:@"AXMenuItem"])focused=attr(focused,@"AXParent");
 NSMutableArray *roots=[NSMutableArray array];
 if(focused)[roots addObject:focused];
 [roots addObjectsFromArray:children(app)];
 for(id root in roots){
   if(![attr(root,@"AXRole") isEqual:@"AXMenu"])continue;
   for(id entry in children(root)){
     NSString *title=attr(entry,@"AXTitle");
     if([title isEqual:@"从队列中移除"]||[title isEqual:@"Remove from Playing Next"]||
        [title isEqual:@"Remove from Queue"])return root;
   }
 }
 return nil;
}
static void closeMenu(id app,id button,id known){
 double saved=stopAt;
 stopAt=uptime()+0.75;
 @try{
   for(int k=0;k<4;k++){
     id menu=known;
     if(!menu){
       @try{menu=buttonMenu(button);}@catch(NSException *staleButton){}
       if(!menu)menu=queueMenu(app);
     }
     if(menu){
       @try{if(perform(menu,kAXCancelAction)==kAXErrorSuccess)return;}@catch(NSException *staleMenu){}
       known=nil;
     }
     usleep(60000);
   }
 }@catch(NSException *ignored){}
 @finally{stopAt=saved;}
}
static NSDictionary *insertNext(id app,id button){
 if(buttonMenu(button)||queueMenu(app))return ERR(@"menu");
 BOOL confirmed=NO,attempted=NO;
 id menu=nil;
 @try{
   AXError pressed=perform(button,kAXPressAction);
   if(pressed!=kAXErrorSuccess&&pressed!=kAXErrorCannotComplete)return ERR(@"menu");
   // Only retry discovery. Never repeat either press, even if its reply is lost.
   for(;;){
     double left=stopAt-uptime();
     if(left<=0.005)break;
     usleep((useconds_t)MIN(40000,left*1000000));
     id target=nil;
     @try{
       menu=buttonMenu(button);
       if(!menu)continue;
       NSArray *entries=children(menu);
       if(!entries.count)continue;
       for(id entry in entries){
         NSString *title=attr(entry,@"AXTitle");
         if([title isEqual:@"插播"]||[title isEqual:@"Play Next"]){target=entry;break;}
       }
       if(!target||![attr(target,@"AXEnabled") boolValue])return ERR(@"unavailableAction");
     }@catch(NSException *e){
       if([e.name isEqual:@"MusicAXTimeout"]&&[e.userInfo[@"slowRead"] boolValue])continue;
       @throw;
     }
     attempted=YES;
     if(perform(target,kAXPressAction)!=kAXErrorSuccess)return ERR(@"unconfirmed");
     confirmed=YES;
     return @{@"ok":@YES};
   }
   return ERR(@"menuTimeout");
 }@catch(NSException *error){
   if(attempted)return ERR(@"unconfirmed");
   if([error.name isEqual:@"MusicAXTimeout"]&&uptime()+0.005>=stopAt)return ERR(@"menuTimeout");
   @throw;
 }@finally{
   if(!confirmed)closeMenu(app,button,menu);
 }
}
static NSDictionary *change(id app,NSArray *rows,NSDictionary *request){
 NSInteger index=[request[@"index"] integerValue];
 if(index<0||index>=rows.count)return ERR(@"changed");
 id row=rows[index];
 NSArray *v=parts(row);
 if(!matches(v,request))return ERR(@"changed");
 if([request[@"op"] isEqual:@"dedupe"]){
   NSInteger head=[request[@"head"] integerValue];
   if(head<0||head>=index)return ERR(@"changed");
   NSArray *first=parts(rows[head]);
   if(!matches(first,request))return ERR(@"changed");
   // Only undo the duplicate left by Play Next, never touch a library row.
   CFArrayRef names=NULL;
   prepare(row,0.4);
   AXError status=AXUIElementCopyActionNames(AX(row),&names);
   if(status==kAXErrorCannotComplete)stopAX();
   if(status==kAXErrorSuccess&&names){
     for(NSString *action in CFBridgingRelease(names)){
       if([action isEqual:@"AXRemove"]||[action hasPrefix:@"Name:移除\n"]||[action hasPrefix:@"Name:Remove\n"]){
         AXError result=perform(row,(__bridge CFStringRef)action);
         if(result==kAXErrorSuccess)return @{@"ok":@YES};
         return ERR(@"unconfirmed");
       }
     }
   }
   return ERR(@"unavailableAction");
 }
 return insertNext(app,v.lastObject);
}
// Remember the last successful table only. AX row order detects moves while
// live text checks catch in-place edits (including the source and album).
static NSArray *lastRows,*lastLabels;
static NSString *lastStamp;
static BOOL unchanged(NSArray *rows,NSString *stamp){
 if(!stamp||![stamp isEqual:lastStamp]||![rows isEqualToArray:lastRows])return NO;
 NSTimeInterval start=NSProcessInfo.processInfo.systemUptime;
 for(NSArray *pair in lastLabels){
   if(NSProcessInfo.processInfo.systemUptime-start>3||![text(pair[0]) isEqual:pair[1]])return NO;
 }
 return YES;
}
static NSString *previousTitle(NSArray *rows,NSInteger boundary){
 if(boundary<2||boundary>=rows.count)return @"";
 NSArray *v=parts(rows[boundary-1]);
 return [ident(v.lastObject) isEqual:@"actionButton"]?text(v.firstObject):@"";
}
// Music advances the history boundary until it reaches its limit. For one
// continuous section only, read its header, neighbours and newly exposed tail.
// A new section, mixed priority queue or unexpected size needs a full read.
static NSDictionary *advance(NSArray *rows,id table,NSDictionary *request){
 NSInteger old=[request[@"boundary"] integerValue], length=[request[@"length"] integerValue];
 if(old<0||length<3||!rows.count)return nil;
 NSInteger b=old;
 if(!isHistory(text(parts(rows.firstObject).firstObject)))b=0;
 if(b>=rows.count)return nil;
 NSArray *header=parts(rows[b]);
 if(!isHeader(header)&&b>0&&b+1<rows.count)header=parts(rows[++b]);
 if(!isHeader(header)||isHistory(text(header.firstObject)))return nil;
 NSInteger first=b+1, size=(NSInteger)rows.count-first;
 if(size!=length&&size!=length-1)return nil;
 NSString *source=header.count>1&&[ident(header[1]) isEqual:@"from"]?text(header[1]):@"";
 NSMutableArray *samples=[NSMutableArray array];
 NSMutableIndexSet *indices=[NSMutableIndexSet indexSetWithIndex:0];
 [indices addIndex:1];
 [indices addIndex:size/2];
 [indices addIndex:length-2];
 [indices addIndex:size-1];
 for(NSUInteger i=indices.firstIndex;i!=NSNotFound;i=[indices indexGreaterThanIndex:i]){
   NSDictionary *song=item(parts(rows[first+i]),first+i);
   if(!song)return nil;
   [samples addObject:song];
 }
 if([attr(table,@"AXRows") count]!=rows.count)return ERR(@"changed");
 return @{@"advanced":@YES,@"boundary":@(b),@"source":source,@"count":@(rows.count),
          @"samples":samples,@"previous":previousTitle(rows,b)};
}
// Check the live history boundary too. Equal row counts and indices alone
// cannot rule out a shortened history and a newly inserted first song.
static BOOL isQueueHead(NSArray *rows,NSInteger index){
 BOOL history=NO;
 for(NSInteger i=0;i<=index;i++){
   if(history&&hasAction(rows[i]))continue;
   NSArray *v=parts(rows[i]);
   if(isHeader(v)){
     history=isHistory(text(v.firstObject));
     continue;
   }
   if(!history)return i==index;
 }
 return NO;
}
static NSDictionary *readApp(id app,NSDictionary *request);
// Do not rely on an AppKit application list from a libuv worker. On a
// background Folia window it can be empty even while Music is responding.
// Cache only a pid, checking its exact system executable before every AX call.
static BOOL isMusic(pid_t pid){
 char path[PROC_PIDPATHINFO_MAXSIZE]={0};
 return pid>0&&proc_pidpath(pid,path,sizeof(path))>0&&
   strcmp(path,"/System/Applications/Music.app/Contents/MacOS/Music")==0;
}
static pid_t musicPid(void){
 static pid_t cached;
 if(isMusic(cached))return cached;
 int size=proc_listpids(PROC_UID_ONLY,getuid(),NULL,0);
 if(size<=0||size>16*1024*1024)return 0;
 size+=128*sizeof(pid_t);
 NSMutableData *buffer=[NSMutableData dataWithLength:size];
 pid_t *pids=buffer.mutableBytes;
 int count=proc_listpids(PROC_UID_ONLY,getuid(),pids,size)/(int)sizeof(pid_t);
 for(int i=0;i<count;i++){
   char name[64]={0};
   if(proc_name(pids[i],name,sizeof(name))>0&&strcmp(name,"Music")==0&&isMusic(pids[i])){
     cached=pids[i];
     return cached;
   }
 }
 return 0;
}
static NSDictionary *readQueue(NSDictionary *request){
 if(!AXIsProcessTrusted())return ERR(@"permission");
 pid_t pid=musicPid();
 if(!pid)return ERR(@"closed");
 AXUIElementRef el=AXUIElementCreateApplication(pid);
 if(!el)return ERR(@"closed");
 return readApp(CFBridgingRelease(el),request);
}
static NSDictionary *readApp(id app,NSDictionary *request){
 NSMutableDictionary *controls=[NSMutableDictionary dictionary];
 id table=findTable(app,controls);
 if(!table){
   id button=controls[@"button"];
   if(!closedSwitch(button))return ERR(@"manualOpen");
   if(![request[@"op"] isEqual:@"open"])return ERR(@"hidden");
   if(perform(button,kAXPressAction)!=kAXErrorSuccess)return ERR(@"manualOpen");
   for(int k=0;k<6&&!table;k++){usleep(110000);table=findTable(app,controls);}
   if(!table)return ERR(@"manualOpen");
 }
 NSArray *rows=attr(table,@"AXRows");
 if(!rows)return ERR(@"busy");
 if([request[@"op"] isEqual:@"advance"]){
   NSDictionary *delta=advance(rows,table,request);
   if(delta)return delta;
 }
 if([request[@"op"] isEqual:@"probe"]&&unchanged(rows,request[@"stamp"])){
   if([rows isEqualToArray:attr(table,@"AXRows")])return @{@"unchanged":@YES};
   return ERR(@"changed");
 }
 if([@[@"top",@"dedupe",@"check"] containsObject:request[@"op"]]){
   if(rows.count!=[request[@"count"] integerValue])return ERR(@"changed");
   if([request[@"op"] isEqual:@"check"]){
    NSInteger i=[request[@"index"] integerValue];
    if(i<0||i>=rows.count)return ERR(@"changed");
    NSArray *v=parts(rows[i]);
    if(!matches(v,request)||!isQueueHead(rows,i))return ERR(@"changed");
    return [rows isEqualToArray:attr(table,@"AXRows")]?@{@"ok":@YES}:ERR(@"changed");
   }
   lastStamp=nil;
   return change(app,rows,request);
 }
 NSMutableArray *items=[NSMutableArray array], *labels=[NSMutableArray array];
 NSString *source=@"",*section=@"";
 BOOL history=NO;
 // In repeated reads, validate the history boundary before skipping the rows.
 NSInteger begin=[request[@"boundary"] integerValue];
 if(begin<=0||begin>=rows.count||!isHistory(text(parts(rows.firstObject).firstObject))||
    !isHeader(parts(rows[begin]))||isHistory(text(parts(rows[begin]).firstObject)))begin=0;
 NSInteger boundary=0;
 NSTimeInterval start=NSProcessInfo.processInfo.systemUptime;
 for(NSInteger i=begin;i<rows.count;i++){
   @autoreleasepool{
    if(NSProcessInfo.processInfo.systemUptime-start>9)return ERR(@"timeout");
    id row=rows[i];
    if(history&&hasAction(row))continue;
    NSArray *v=parts(row);
    if(v.count<2)return ERR(@"busy");
    if(isHeader(v)){
      section=text(v.firstObject);
      history=isHistory(section);
      if(!history&&!items.count&&!boundary)boundary=i;
      [labels addObject:@[v.firstObject,section]];
      if(v.count>1&&[ident(v[1]) isEqual:@"from"]){
        source=text(v[1]);
        [labels addObject:@[v[1],source]];
      }
      continue;
    }
    if(history)continue;
    NSDictionary *x=item(v,i);
    if(!x)return ERR(@"busy");
    [labels addObject:@[v.firstObject,x[@"title"]]];
    [labels addObject:@[v[1],x[@"by"]]];
    [items addObject:x];
   }
 }
 if([attr(table,@"AXRows") count]!=rows.count)return ERR(@"changed");
 if(items.count){
    NSDictionary *head=items.firstObject;
    if(![text(parts(rows[[head[@"index"] integerValue]]).firstObject) isEqual:head[@"title"]])return ERR(@"changed");
 }
 lastRows=rows;
 lastLabels=labels;
 lastStamp=NSUUID.UUID.UUIDString;
 return @{@"previous":previousTitle(rows,boundary),@"stamp":lastStamp,@"boundary":@(boundary),@"items":items,@"count":@(rows.count),@"source":source,@"section":section};
}

// Do not make another libuv worker wait for a slow Music request.
static pthread_mutex_t gate=PTHREAD_MUTEX_INITIALIZER;
static NSDictionary *boundedRead(NSDictionary *cmd,double submitted){
 if(pthread_mutex_trylock(&gate))return ERR(@"busy");
 @try{
   double budget=MIN(11.5,[cmd[@"budgetMs"] doubleValue]/1000.0);
   stopAt=submitted+budget;
   if(uptime()>=stopAt)return ERR(@"timeout");
   return readQueue(cmd);
 }@catch(NSException *e){
   return [e.name isEqual:@"MusicAXTimeout"]?ERR(@"timeout"):ERR(@"unavailable");
 }@finally{
   pthread_mutex_unlock(&gate);
 }
}
#ifndef QUEUE_FIXTURE
typedef struct { double submitted; napi_async_work work; napi_deferred deferred; char *result; char input[16384]; } Job;
static void execute(napi_env env,void *context){
 @autoreleasepool{
   Job *job=context;
   @try{
     NSDictionary* cmd=[NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:job->input length:strlen(job->input)] options:0 error:nil];
     NSDictionary *reply=boundedRead(cmd,job->submitted);
     NSData *data=[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
     if(data)job->result=strdup([[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] UTF8String]);
   }@catch(NSException* e){}
 }
}
static void finish(napi_env env,napi_status status,void *context){
 Job *job=context;
 napi_value value;
 napi_create_string_utf8(env,job->result?:"{\"error\":\"unavailable\"}",NAPI_AUTO_LENGTH,&value);
 napi_resolve_deferred(env,job->deferred,value);
 napi_delete_async_work(env,job->work);
 free(job->result);free(job);
}
static napi_value readAsync(napi_env env,napi_callback_info info){
 Job *job=calloc(1,sizeof(Job));
 job->submitted=uptime();
 napi_value name,promise,arg; size_t argc=1;
 napi_get_cb_info(env,info,&argc,&arg,NULL,NULL);
 if(argc!=1||napi_get_value_string_utf8(env,arg,job->input,sizeof(job->input),NULL)!=napi_ok){
   free(job);napi_throw_type_error(env,NULL,"invalid queue request");return NULL;
 }
 napi_create_promise(env,&job->deferred,&promise);
 napi_create_string_utf8(env,"MusicQueue",NAPI_AUTO_LENGTH,&name);
 napi_create_async_work(env,NULL,name,execute,finish,job,&job->work);
 napi_queue_async_work(env,job->work);
 return promise;
}
static napi_value init(napi_env env,napi_value exports){
 napi_value fn;
 napi_create_function(env,"readQueue",NAPI_AUTO_LENGTH,readAsync,NULL,&fn);
 return fn;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME,init)

#endif

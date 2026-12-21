// Offline Objective-C tests. No real AX access, UI input, or Music launch.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#include <assert.h>

static int actions,cancels,attempts,reads,expiredCalls;
static id exposed,focused,app,ready;
static AXError itemStatus,buttonStatus;
static BOOL stall;
static int slowReads;
static AXError limitAX(AXUIElementRef e,float seconds){
 assert(seconds>0&&seconds<=0.401);
 ready=(__bridge id)e;
 return kAXErrorSuccess;
}
static id verify(AXUIElementRef e){
 assert(ready==(__bridge id)e);
 id object=ready; ready=nil; return object;
}
static AXError attribute(AXUIElementRef e,CFStringRef name,CFTypeRef *out){
 id object=verify(e);
 reads++;
 if(stall)return kAXErrorCannotComplete;
 NSString *key=(__bridge NSString*)name;
 if(actions&&slowReads>0&&[key isEqual:@"AXChildren"]&&[object[@"AXRole"] isEqual:@"AXButton"]){
   slowReads--;return kAXErrorCannotComplete;
 }
 id value=object[key];
 if(object==app&&[key isEqual:@"AXFocusedUIElement"])value=focused;
 if(!value)return kAXErrorAttributeUnsupported;
 *out=CFBridgingRetain(value);
 return kAXErrorSuccess;
}
static AXError act(AXUIElementRef e,CFStringRef cmd){
 id object=verify(e);
 if(CFEqual(cmd,kAXCancelAction)){cancels++;return kAXErrorSuccess;}
 actions++;
 if([object[@"AXRole"] isEqual:@"AXMenuItem"]){attempts++;return itemStatus;}
 if(exposed)object[@"AXChildren"]=@[exposed];
 if(object[@"focusAfterPress"])focused=object[@"focusAfterPress"];
 return buttonStatus;
}
static AXError listActions(AXUIElementRef e,CFArrayRef *out){
 verify(e);
 *out=(__bridge_retained CFArrayRef)@[@"AXRemove"];
 return kAXErrorSuccess;
}
#define QUEUE_FIXTURE 1
#define AXUIElementSetMessagingTimeout limitAX
#define AXUIElementCopyAttributeValue attribute
#define AXUIElementPerformAction act
#define AXUIElementCopyActionNames listActions
#define usleep(t) (stopAt-=(t)/1000000.0)
#include "queue.m"
static NSDictionary *row(NSString *key){
 return @{@"AXChildren":@[@{@"AXChildren":@[@{@"AXValue":@"Song"},@{@"AXValue":@"By"},@{@"AXIdentifier":key}]}]};
}
static NSMutableDictionary *button(void){
 return [@{@"AXRole":@"AXButton",@"AXIdentifier":@"upNextButton",@"AXEnabled":@YES} mutableCopy];
}
static NSDictionary *menu(NSArray *titles){
 NSMutableArray *entries=[NSMutableArray array];
 for(NSString *title in titles)[entries addObject:@{@"AXRole":@"AXMenuItem",@"AXTitle":title,@"AXEnabled":@YES}];
 return @{@"AXRole":@"AXMenu",@"AXChildren":entries};
}
static void resetFixture(void){
 actions=cancels=attempts=reads=slowReads=0;
 stall=NO;buttonStatus=itemStatus=kAXErrorSuccess;exposed=focused=nil;
 stopAt=uptime()+4;
 app=@{@"AXRole":@"AXApplication"};
}
int main(void){
 @autoreleasepool{
   resetFixture();
   NSMutableDictionary *btn=button();
   app=@{@"AXWindows":@[btn]};
   NSDictionary *open=@{@"op":@"open"};
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXValue"]=@0;
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXRole"]=@"AXCheckBox";
   btn[@"AXEnabled"]=@NO;
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXEnabled"]=@YES;
   btn[@"AXValue"]=@1;
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   btn[@"AXValue"]=@0;
   assert([readApp(app,@{@"op":@"read"})[@"error"] isEqual:@"hidden"]);
   assert(actions==0);
   assert([readApp(app,open)[@"error"] isEqual:@"manualOpen"]);
   assert(actions==1);
   NSDictionary *table=@{@"AXRole":@"AXTable",@"AXRows":@[]};
   NSDictionary *panel=@{@"AXRole":@"AXGroup",@"AXIdentifier":@"headerContainer",@"AXChildren":@[table]};
   app=@{@"AXWindows":@[btn,panel]};
   assert([readApp(app,open)[@"items"] count]==0&&actions==1);
   NSArray *movedHead=@[row(@"action"),row(@"actionButton"),row(@"actionButton")];
   assert(isQueueHead(movedHead,1));
   assert(!isQueueHead(movedHead,2));
   assert(!isHeader(@[@{@"AXValue":@"partial"}]));
   assert(isHeader((@[@{},@{@"AXIdentifier":@"action"}])));
   assert(!item((@[@{},@{@"AXIdentifier":@"actionButton"}]),1));
   NSDictionary *req=@{@"op":@"dedupe",@"index":@1,@"head":@0,@"title":@"Song",@"by":@"By"};
   NSArray *invalid=@[row(@"action"),row(@"actionButton")];
   assert([change(app,invalid,req)[@"error"] isEqual:@"changed"]&&actions==1);
   resetFixture();
   exposed=menu(@[@"Play Next",@"插播"]);
   itemStatus=kAXErrorCannotComplete;
   assert([insertNext(app,button())[@"error"] isEqual:@"unconfirmed"]);
   assert(attempts==1&&cancels==1);
   resetFixture();
   exposed=menu(@[@"其它"]);
   assert([insertNext(app,button())[@"error"] isEqual:@"unavailableAction"]);
   assert(!attempts&&cancels==1);
   resetFixture();
   btn=button();
   btn[@"focusAfterPress"]=menu(@[@"从队列中移除",@"插播"]);
   assert([insertNext(app,btn)[@"error"] isEqual:@"menuTimeout"]);
   assert(!attempts&&cancels==1);
   resetFixture();
   exposed=menu(@[@"插播"]);slowReads=16;
   assert([insertNext(app,button())[@"ok"] boolValue]);
   assert(!slowReads&&actions==2&&attempts==1&&!cancels);
   resetFixture();
   btn=button();btn[@"focusAfterPress"]=menu(@[@"从队列中移除",@"插播"]);
   slowReads=1000;stopAt=uptime()+0.2;
   assert([insertNext(app,btn)[@"error"] isEqual:@"menuTimeout"]);
   assert(actions==1&&slowReads>0);
   assert(!attempts&&cancels==1);
   resetFixture();
   focused=menu(@[@"Remove from Queue"]);
   assert([insertNext(app,button())[@"error"] isEqual:@"menu"]);
   assert(!actions&&!cancels);
   resetFixture();
   buttonStatus=kAXErrorCannotComplete;
   exposed=menu(@[@"插播"]);
   assert([insertNext(app,button())[@"ok"] boolValue]);
   assert(attempts==1&&!cancels);
   resetFixture();
   assert([boundedRead(@{@"budgetMs":@5},uptime()-1)[@"error"] isEqual:@"timeout"]);
   assert(!actions&&!reads);
   resetFixture();stall=YES;
   BOOL timedOut=NO;
   @try{attr(btn,@"AXRole");}@catch(NSException *e){timedOut=[e.name isEqual:@"MusicAXTimeout"];}
   assert(timedOut&&reads==1&&!actions);
   stopAt=uptime()-1;
   @try{perform(btn,kAXPressAction);}@catch(NSException *e){expiredCalls++;}
   assert(expiredCalls==1&&!actions);
   puts("PASS: native switch, headers, row guards, menus, single-dispatch, deadlines and stalled AX");
 }
 return 0;
}

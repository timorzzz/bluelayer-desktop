
mockWindows('main'); mockConvertFileSrc('macos');window.calls=[];window.subLoads=0;window.acceptLogin=true;window.paid=true;window.tunOn=false;window.proxyOn=false;window.writes=[];
window.cfg={language:'zh',enable_system_proxy:false,enable_tun_mode:false,verge_mixed_port:17897};
let profiles=[];
mockIPC(async (cmd, arg)=>{
  window.calls.push(cmd);
  if(cmd==='bluelayer_http_text') {
    const path=new URL(arg.request.url).pathname;
    let body={code:200,data:window.paid ? {class:1,class_expire:'2099-12-31 23:59:59',pc_sub:'/fixture-sub',username:'fixture',traffic:{total:4294967296,used:1073741824}} : {class:0,username:'fixture'}};
    if(path==='/fixture-sub'){
      window.subLoads++;
      return {status:200,headers:[],text:'proxies: [{ name: fixture, type: socks5, server: 127.0.0.1, port: 65530 }]'};
    }
    if(path==='/v1/pc-update'||path==='/v1/pc-alert') return {status:200,headers:[],text:'{"code":200,"data":null}'};
    if(path.endsWith('login.json')) body={panels:['https://panel.example.test']};
    else if(path==='/v1/config') body={login:{},nav:[]};
    else if(path==='/v1/login' && !window.acceptLogin) body={code:400,info:'模拟账号密码错误'};
    return {status:200,headers:[['Set-Cookie','session=fixture; Path=/']],text:JSON.stringify(body)};
  }
  if(cmd==='encrypt_local_data')return btoa(unescape(encodeURIComponent(arg.data)));
  if(cmd==='decrypt_local_data')return decodeURIComponent(escape(atob(arg.payload)));
  if(cmd==='get_verge_config') return {...window.cfg};
  if(cmd==='get_profiles') return {items:profiles,current:profiles[0]?.uid};
  if(cmd==='create_profile'){profiles=[{...arg.item,uid:'fixture'}];return;}
  if(cmd==='delete_profile'){profiles=[];return;}
  if(cmd==='patch_profiles_config')return true;
  if(cmd==='patch_verge_config'){
    const patch=arg.payload;window.writes.push({...patch});
    if('enable_tun_mode' in patch && window.rejectTun)throw new Error('模拟内核拒绝虚拟网卡');
    if(window.delayProxy && 'enable_system_proxy' in patch) await new Promise(r=>setTimeout(r,220));
    Object.assign(window.cfg,patch);
    if('enable_system_proxy' in patch)window.proxyOn=patch.enable_system_proxy;
    if('enable_tun_mode' in patch && !window.ignoreTun)window.tunOn=patch.enable_tun_mode;
    return;
  }
  if(cmd==='get_sys_proxy')return {enable:window.proxyOn && !window.cfg.proxy_auto_config,server:'127.0.0.1:17897'};
  if(cmd==='get_auto_proxy')return {enable:window.proxyOn && !!window.cfg.proxy_auto_config,url:'http://127.0.0.1:33431/commands/pac',pac_port:33431};
  if(cmd==='is_service_available'||cmd==='is_admin')return true;
  if(cmd==='get_clash_logs')return [];
  if(cmd==='plugin:app|version')return window.fixtureAppVersion;
  if(cmd==='read_bluelayer_core_snapshot'){
    if(arg.kind==='proxies')return {proxies:{fixture:{name:'fixture',type:'Socks5',history:[]},DIRECT:{name:'DIRECT',type:'Direct',history:[]},REJECT:{name:'REJECT',type:'Reject',history:[]},GLOBAL:{name:'GLOBAL',type:'Selector',all:['fixture'],now:'fixture',history:[]},select:{name:'select',type:'Selector',all:['fixture'],now:'fixture',history:[]}}};
    if(arg.kind==='providers')return {providers:{}};
    return {mode:'rule',tun:{enable:window.tunOn},'mixed-port':17897};
  }
  if(cmd.includes('get_rules'))return {rules:[]};
  if(cmd.includes('get_providers'))return {providers:{}};
  if(cmd==='get_system_proxy'||cmd==='get_autotem_proxy')return {enable:false};
  if(cmd.includes('is_'))return false;
  return null;
}, {shouldMockEvents:true});

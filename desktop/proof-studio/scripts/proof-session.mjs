import {spawn} from 'node:child_process';

// Bind to the current Windows user and site. Never put a session on the command line.
export function protectSession(input,test,decode=false){
  const command=`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $text=[Text.Encoding]::UTF8
    $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
    $salt=$text.GetBytes('sjbz-proof-${test?'test':'production'}')
    $inputText=[Console]::In.ReadToEnd()
    $result=${decode?
      '$text.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($inputText),$salt,$scope))':
      '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($text.GetBytes($inputText),$salt,$scope))'}
    [Console]::Out.Write($result)`;
  return new Promise((resolve,reject)=>{
    const ps=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
      {windowsHide:true,timeout:7000,stdio:['pipe','pipe','ignore']});
    let value='';
    const fail=()=>reject(Error('无法使用 Windows 用户凭据保护'));
    ps.on('error',fail);
    ps.stdin.on('error',fail);
    ps.stdout.on('data',b=>{value+=b;});
    ps.on('close',code=>code===0 && value?resolve(value):fail());
    ps.stdin.end(input);
  });
}

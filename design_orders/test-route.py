"""Install only the verified test location. Never alter server names, certs or default locations."""
import hashlib
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

site=Path("/www/server/panel/vhost/nginx/ai.513sjbz.com.conf")
snippet=Path(__file__).with_name("test-location.conf").resolve()
nginx="/www/server/nginx/sbin/nginx"
anchor=b"    location / {"
extra=("    include "+str(snippet)+";\n").encode()
before=site.read_bytes()


def check(*args):
    subprocess.run(args,check=True,timeout=25)


def replace(data):
    tmp=site.with_suffix(".design-next")
    with tmp.open("xb") as f:
        f.write(data)
    shutil.copystat(site,tmp)
    os.replace(tmp,site)


def reload():
    check(nginx,"-t")
    check(nginx,"-s","reload")
    time.sleep(2)


if __name__=="__main__":
    if site.is_symlink() or len(sys.argv)!=3 or hashlib.sha256(before).hexdigest()!=sys.argv[2]:
        sys.exit("Unexpected vhost, verify again")
    remove=sys.argv[1]=="remove"
    if remove and before.count(extra)==1:
        after=before.replace(extra,b"")
    elif sys.argv[1]=="add" and before.count(anchor)==1 and b"design-test" not in before:
        check("curl","-fsS","--max-time","5","http://127.0.0.1:18759/health")
        after=before.replace(anchor,extra+anchor)
    else:
        sys.exit("Unexpected location")
    check(nginx,"-t")
    backup=Path("/var/backups")/("sj-design-vhost-"+str(time.time_ns()))
    backup.mkdir(mode=0o700)
    shutil.copy2(site,backup/site.name)
    print("Saved",backup,flush=True)
    if before!=site.read_bytes():
        sys.exit("Configuration changed while preparing")
    replace(after)
    try:
        reload()
        for path in (["admin/login"] if remove else ["design-test/health","design-test/","admin/login"]):
            check("curl","-fsS","--max-time","10","-o","/dev/null","https://ai.513sjbz.com/"+path)
    except BaseException:
        if site.read_bytes()==after:
            replace(before)
            reload()
        raise

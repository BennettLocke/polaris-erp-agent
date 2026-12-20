"""Provision high-entropy, test-only credentials without sending their plaintext to the host."""
import argparse
import hashlib
import os
import secrets
import sys
import re
from pathlib import Path


def provision(path, line):
    if not re.fullmatch(r"proof-admin:测试设计师:[0-9a-f]{64}:[0-9a-f]{64}",line):
        raise ValueError("Invalid account record")
    with (path/"accounts").open("x",encoding="utf8") as f:
        f.write(line+"\n")
    with (path/"session.key").open("xb") as f:
        f.write(secrets.token_bytes(48))


def fingerprint(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


if __name__=="__main__":
    os.umask(0o077)
    p=argparse.ArgumentParser()
    p.add_argument("--install",type=Path)
    p.add_argument("--new",type=Path)
    p.add_argument("--local",type=Path)
    args=p.parse_args()
    if args.install:
        provision(args.install,sys.stdin.buffer.read().decode("utf8").strip())
    elif args.local:
        provision(args.local,"proof-admin:测试设计师:"+fingerprint("local-fixture")+":"+fingerprint("local-token"))
    elif args.new:
        password, token = secrets.token_urlsafe(24), secrets.token_urlsafe(32)
        args.new.mkdir(parents=True,exist_ok=False)
        (args.new/"employee.txt").write_text("https://ai.513sjbz.com/design-test/\nproof-admin\n"+password+"\n",encoding="utf8")
        (args.new/"mini-token.txt").write_text(token+"\n",encoding="utf8")
        (args.new/"account.hash").write_text("proof-admin:测试设计师:"+fingerprint(password)+":"+fingerprint(token)+"\n",encoding="utf8")

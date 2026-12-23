import argparse
from pathlib import Path
from .site import create

if __name__=="__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--local",type=Path)
    args = parser.parse_args()
    public = Path(__file__).resolve().parents[1]/"apps/desktop/proof-studio/dist/design"
    if args.local:
        create(args.local,public,"http://127.0.0.1:18759").run(host="127.0.0.1",port=18759,debug=False)
    else:
        from waitress import serve
        serve(create("/var/lib/sj-design-test",public,"https://ai.513sjbz.com"),
              host="127.0.0.1",port=18759,threads=3,max_request_body_size=21*1024*1024)

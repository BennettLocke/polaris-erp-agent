import json
from unittest.mock import Mock

import pytest
from werkzeug.security import generate_password_hash
from werkzeug.middleware.dispatcher import DispatcherMiddleware
from werkzeug.test import Client
from werkzeug.wrappers import Response

from design_orders import site
from design_orders.accounts import provision
from design_orders.archive import sha
from src.channels import http_api as erp
from src.services.business.auth import AuthService


@pytest.fixture
def services(tmp_path, monkeypatch):
    user = dict(id=42, username="editor", display_name="管理员甲", role="admin", is_admin=0,
                approval_status="approved", is_active=1, password_hash=generate_password_hash("fixture"))
    auth = AuthService(db=Mock())
    monkeypatch.setattr(auth, "user_by_account", lambda key: user.copy() if key==user["username"] else None)
    monkeypatch.setattr(auth, "user_by_id", lambda uid: user.copy() if uid==user["id"] else None)
    monkeypatch.setattr(erp, "get_auth_service", lambda:auth)
    website = erp.app.test_client()
    provision(tmp_path,"proof-admin:测试设计师:"+sha(b"fixture")+":"+sha(b"readonly"))
    app = site.create(tmp_path,tmp_path,"https://ai.513sjbz.com")
    # Match nginx: browsers see /design-test/, the Flask application sees /.
    design = Client(DispatcherMiddleware(Response(status=404),{"/design-test":app}))
    def post(path, **kwargs):
        return design.post("/design-test"+path,base_url="https://ai.513sjbz.com",**kwargs)

    class Loopback:
        def __init__(self, host, port, timeout):
            assert (host,port)==("127.0.0.1",8080)

        def request(self, method, path, body, headers):
            assert method=="POST" and path=="/api/web-auth/design-verify"
            assert list(json.loads(body))==["ticket"]
            self.reply=website.post(path,data=body,headers=headers)

        def getresponse(self):
            return Mock(status=self.reply.status_code,read=lambda n:self.reply.data[:n])

        def close(self):
            pass

    monkeypatch.setattr(site,"HTTPConnection",Loopback)
    return website,post,auth,user


def login(website, **overrides):
    return website.post("/api/web-auth/design-login",json={"username":"editor","password":"fixture",**overrides})


def test_no_design_access_for_nonadmins(services):
    website, design, auth, user = services
    assert login(website,password="wrong").status_code==401
    assert login(website,username="proof-admin").status_code==401
    for changes in [dict(is_active=0),dict(is_active=1,approval_status="pending"),
                    dict(approval_status="approved",role="staff")]:
        user.update(changes)
        assert login(website,is_admin=1,role="admin").status_code==403
    auth.db.execute.assert_not_called()
    assert design("/api/web-auth/login",json={"username":"proof-admin","password":"fixture"}).status_code==401
    assert design("/api/web-auth/login",json={"ticket":"invalid"}).status_code==401
    assert auth.login_web_user(username="editor",password="fixture")["code"]==0
    user["is_admin"]=1
    assert login(website).status_code==200


@pytest.mark.parametrize("change,status", [
    ({"is_active":0},403), ({"role":"staff"},403), ({"approval_status":"rejected"},403),
    ({"password_hash":"changed"},401)
])
def test_design_scope_and_revocation(services,change,status):
    website,design,_,user=services
    result=login(website)
    assert result.status_code==200 and "Set-Cookie" not in result.headers
    assert list(result.json["data"])==["ticket"]
    assert design("/api/web-auth/login",json=result.json["data"]).json["data"]=={"designer":"管理员甲"}
    assert design("/api/design/list",json={}).status_code==200
    assert design("/api/mini/design/list",json={}).status_code==403
    user.update(change)
    assert design("/api/design/publish/start",json={}).status_code==status
    assert design("/api/design/list",json={}).status_code==401


def test_design_auth_outage_and_expiry(services,monkeypatch):
    website,design,_,_=services
    ticket=login(website).json["data"]
    assert design("/api/web-auth/login",json=ticket).status_code==200
    with monkeypatch.context() as m:
        m.setattr(site,"HTTPConnection",Mock(return_value=Mock(request=Mock(side_effect=TimeoutError))))
        assert design("/api/design/list",json={}).status_code==503
    assert design("/api/design/list",json={}).status_code==200
    import itsdangerous
    now=itsdangerous.TimestampSigner("fixture").get_timestamp()
    monkeypatch.setattr(itsdangerous.TimestampSigner,"get_timestamp",lambda self:now+8*3600+1)
    assert design("/api/web-auth/login",json=ticket).status_code==401

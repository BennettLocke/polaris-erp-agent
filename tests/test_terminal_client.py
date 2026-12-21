"""Exercise desktop transport without creating Windows print jobs."""
import os
from pathlib import Path
import pytest

pytestmark = pytest.mark.skipif(os.name!="nt",reason="Windows desktop")


@pytest.fixture
def agent(monkeypatch,tmp_path):
    root=Path(__file__).parents[1]
    monkeypatch.syspath_prepend(str(root/".deps"))
    monkeypatch.syspath_prepend(str(root/"scripts"/"print_terminal"))
    import agent
    monkeypatch.setattr(agent,"RECEIPT",tmp_path/"receipt.json")
    monkeypatch.setattr(agent.label_device,"devices",lambda:["USB"])
    return agent


def test_no_reprint_on_lost_response(agent,monkeypatch):
    options=dict(credential="test",terminal=9,label=dict(device="USB",width=60,height=40))
    requests=[]
    jobs=[]
    def fake(endpoint,body,token):
        requests.append(body)
        if len(requests)==1:
            assert body=={"label":"USB","sales":""}
            return {"task":dict(device="USB",id=1,kind="label",calibration=True,claim="job")}
        assert body["state"]=="sent"
        if len(requests)==2:
            raise TimeoutError()
        return {"accepted":True}
    monkeypatch.setattr(agent,"post",fake)
    monkeypatch.setattr(agent.label_device,"print_label",lambda task,cfg:jobs.append(task) or ("sent","ok"))
    agent.tick(options)
    with pytest.raises(TimeoutError):
        agent.tick(options)
    assert agent.RECEIPT.exists()
    agent.tick(options)
    assert len(jobs)==1 and not agent.RECEIPT.exists()
    assert requests[1]==requests[2]


def test_device_mismatch(agent,monkeypatch):
    options=dict(credential="test",terminal=9,label=dict(device="USB"),sales_paused=True)
    monkeypatch.setattr(agent,"post",lambda *args:{"task":dict(id=2,device="Other",claim="job",kind="sales")})
    monkeypatch.setattr(agent,"sales",lambda task:pytest.fail("wrong printer"))
    agent.tick(options)
    assert agent.read(agent.RECEIPT)["state"]=="failed"


def test_interrupted_before_receipt(agent,monkeypatch):
    options=dict(credential="test",terminal=9,label=dict(device="USB"))
    monkeypatch.setattr(agent,"post",lambda *args:{"task":dict(id=2,device="USB",claim="job",kind="label")})
    def interrupted(*args):
        raise RuntimeError("printer service interrupted")
    monkeypatch.setattr(agent.label_device,"print_label",interrupted)
    with pytest.raises(RuntimeError):
        agent.tick(options)
    assert agent.read(agent.RECEIPT)["state"]=="unknown"

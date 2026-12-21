"""One send through ace_cli._learn, the sender the queue replay uses (learn_once). Test driver only: the Python learn
chain (run_learn: send + queue hold/settle) is gone, the mod's detached child is the one live sender."""
import uuid


def send_trace(cli, trace, *, retrieval_id=None, applied_log_ids=None, org=None, project=None, verbosity='detailed',
               timeout=300, hook_event_name='Stop'):
    """(parsed_or_None, ms)"""
    return cli._learn(trace, retrieval_id=retrieval_id, applied_log_ids=applied_log_ids, org=org, project=project,
                      verbosity=verbosity, timeout=timeout, hook_event_name=hook_event_name,
                      idempotency_key=uuid.uuid4().hex)[:2]

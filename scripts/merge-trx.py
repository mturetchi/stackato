"""Export identities and signatures only. Never export raw test messages or parameters."""
import hashlib
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def summarize(path):
    report = ET.parse(path)
    summary = report.find('./{*}ResultSummary')
    if summary.attrib['outcome'] not in ('Completed', 'Failed', 'Passed'):
        raise ValueError('Test run did not finish')
    counters = summary.find('{*}Counters')
    counts = {key: int(counters.attrib[key]) for key in ('total', 'executed', 'passed', 'failed')}
    if any(int(counters.get(k, 0)) for k in ('error','timeout','aborted','inconclusive','notRunnable','disconnected')):
        raise ValueError('Incomplete test run')
    rows = []
    for test in report.findall('./{*}Results/{*}UnitTestResult'):
        name = test.attrib['testName']
        outcome = test.attrib['outcome']
        identity = digest(test.attrib['testId'] + '\0' + name)
        if outcome == 'Passed':
            rows.append([identity, 'pass'])
            continue
        if outcome not in ('Failed', 'NotExecuted'):
            raise ValueError('Unsupported case outcome')
        error = test.find('./{*}Output/{*}ErrorInfo')
        message = error.findtext('{*}Message', '') if error is not None else ''
        stack = error.findtext('{*}StackTrace', '') if error is not None else ''
        label = re.sub(r'[^a-zA-Z0-9_.+\x60-]', '_', name.split('(')[0])[:220]
        infra = not message or re.search(r'timeout|timed out|download|connection refused|no such file|outofmemory|testhost|taskcanceled',message,re.I)
        status = 'skip' if outcome == 'NotExecuted' else 'infra' if infra else 'fail'
        rows.append([identity, status, label, digest(message + '\0' + stack)])
    return dict(**counts, rows=sorted(rows))

if __name__ == '__main__':
    print(json.dumps(summarize(Path(sys.argv[1])), separators=(',', ':')))

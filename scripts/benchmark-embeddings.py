# /// script
# requires-python = ">=3.11"
# dependencies = ["onnxruntime==1.32.0", "numpy==2.6.0", "tokenizers==0.22.2"]
# ///
"""Optional local retrieval experiment. Never used for production memory."""
import hashlib, json, os, sys, urllib.request
from pathlib import Path
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

base = 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/'
directory = Path(os.getenv('STACKATO_BENCH_CACHE', Path.home()/'.cache/stackato/bench-e5'))
directory.mkdir(parents=True, exist_ok=True)

def fetch(name, remote, checksum):
    path = directory/name
    if not path.exists():
        with urllib.request.urlopen(base + remote, timeout=120) as res:
            data = res.read()
        if hashlib.sha256(data).hexdigest() != checksum:
            raise ValueError('Model download checksum mismatch')
        path.write_bytes(data)
    if hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
        raise ValueError('Cached model checksum mismatch')
    return str(path)

tokenizer = Tokenizer.from_file(fetch('tokenizer.json', 'tokenizer.json', '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'))
tokenizer.enable_padding(pad_id=1, pad_token='<pad>')
session = ort.InferenceSession(fetch('model.onnx', 'onnx/model_quantized.onnx', 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193'),providers=['CPUExecutionProvider'])

def encode(texts, prefix):
    tokens=tokenizer.encode_batch([prefix+t for t in texts])
    mask=np.array([t.attention_mask for t in tokens],dtype=np.int64)
    inputs={'input_ids':np.array([t.ids for t in tokens],dtype=np.int64),'attention_mask':mask,'token_type_ids':np.zeros_like(mask)}
    embeddings=session.run(None,{p.name:inputs[p.name] for p in session.get_inputs()})[0]
    pooled=(embeddings*mask[:,:,None]).sum(axis=1)
    return pooled/np.linalg.norm(pooled,axis=1,keepdims=True)

data=json.load(sys.stdin)
scores=encode(data['queries'],'query: ') @ encode(data['corpus'],'passage: ').T
print(json.dumps([int(row.argmax()) if row.max()>=.80 else -1 for row in scores]))

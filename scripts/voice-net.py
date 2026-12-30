#!/usr/bin/env python3
"""Makes the weights of the voice detection (VoiceNet.java, voice-net.js) from Silero VAD's
silero_vad_16k.safetensors (github.com/snakers4/silero-vad, MIT; its notice is voice-net-license.txt beside them):

  scripts/voice-net.py silero_vad_16k.safetensors

A file of 32-bit little-endian floats; the desktop app uses the same one (assets.js)."""
import json, os, struct, sys

ORDER = ["stft_conv.weight", "conv1.weight", "conv1.bias", "conv2.weight", "conv2.bias", "conv3.weight", "conv3.bias",
         "conv4.weight", "conv4.bias", "lstm_cell.weight_ih", "lstm_cell.weight_hh", ("lstm_cell.bias_ih", "lstm_cell.bias_hh"),
         "final_conv.weight", "final_conv.bias"]
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")

data = open(sys.argv[1], "rb").read()
size = struct.unpack("<Q", data[:8])[0]
header = json.loads(data[8:8 + size])


def layer(name):
    if isinstance(name, tuple):  # Two biases that are only ever added.
        a, b = (struct.unpack("<%df" % (len(x) // 4), x) for x in map(layer, name))
        return struct.pack("<%df" % len(a), *(x + y for x, y in zip(a, b)))
    start, end = header[name]["data_offsets"]
    return data[8 + size + start:8 + size + end]


out = b"".join(layer(n) for n in ORDER)
open(os.path.join(ROOT, "app/src/main/assets/voice-net.bin"), "wb").write(out)
print(len(out), "bytes")

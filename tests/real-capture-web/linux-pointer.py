#!/usr/bin/env python3
# Pointer driver for the real screen recording test on Linux (CI, an X11 display such as Xvfb):
# while the app's interface test records the display (testing/uitest.ts, ZEYVOLA_TEST_REAL_CAPTURE=1),
# this shows a known square on top of everything and moves the pointer to known places, then writes
# clicks.json the way windows-clicks.ps1 does, so the recording is checked against it.
#
#   python3 tests/real-capture-web/linux-pointer.py <signal dir> [timeout seconds]
#
# The app leaves "recording" in the signal folder once the recording runs and "stopped" when it ends.
# It only moves the pointer (xdotool), it does not click: Zeyvola records no clicks on Linux, and
# without a window manager the app's own window stays on the screen, where a click would press its
# buttons. Uses Python's tkinter, xdotool and xwd (the square's colour as the X server holds it);
# test machines only, nothing here ships with the app.
import json
import os
import struct
import subprocess
import sys
import time
import tkinter as tk

sig = sys.argv[1]
timeout = float(sys.argv[2]) if len(sys.argv) > 2 else 900
started = os.path.join(sig, 'recording')
stopped = os.path.join(sig, 'stopped')
deadline = time.time() + timeout
while not os.path.exists(started):
    if time.time() > deadline:
        print('linux-pointer: kayıt başlamadı')
        sys.exit(1)
    time.sleep(0.1)

# A 240 × 240 px magenta square on black, in the middle of the screen, above every other window.
root = tk.Tk()
w, h = root.winfo_screenwidth(), root.winfo_screenheight()
size = 240
x0, y0 = (w - size - 40) // 2, (h - size - 40) // 2
root.overrideredirect(True)
root.geometry(f'{size + 40}x{size + 40}+{x0}+{y0}')
root.configure(bg='black')
tk.Frame(root, bg='#ff00ff', width=size, height=size).place(x=20, y=20)
root.attributes('-topmost', True)
root.lift()


def pump(ms):
    # Without a window manager nothing keeps the square above a window the app raises later.
    end = time.time() + ms / 1000
    while time.time() < end:
        root.lift()
        root.update()
        time.sleep(0.015)


def screen_color(cx, cy):
    """Average RGB of a 40 × 40 px area around (cx, cy), read from the X server with xwd -root."""
    try:
        d = subprocess.run(['xwd', '-root', '-silent'], check=True, capture_output=True, timeout=20).stdout
        f = struct.unpack('>25I', d[:100])
        # XWDFileHeader: header_size, file_version, pixmap_format, pixmap_depth, pixmap_width,
        # pixmap_height, xoffset, byte_order, bitmap_unit, bitmap_bit_order, bitmap_pad,
        # bits_per_pixel, bytes_per_line, visual_class, red/green/blue_mask, bits_per_rgb,
        # colormap_entries, ncolors, ... (then the window name, ncolors × 12-byte colours, the pixels).
        header, byte_order, bpp, bpl = f[0], f[7], f[11], f[12]
        masks, ncolors = f[14:17], f[19]
        if bpp not in (24, 32):
            return f'okunamadi: {bpp} bit/piksel'
        data = header + ncolors * 12
        order = '<' if byte_order == 0 else '>'
        shift = lambda m: (m & -m).bit_length() - 1
        acc, n = [0, 0, 0], 0
        for y in range(cy - 20, cy + 20, 4):
            for x in range(cx - 20, cx + 20, 4):
                o = data + y * bpl + x * (bpp // 8)
                px = struct.unpack(order + 'I', d[o:o + 4] if bpp == 32 else (d[o:o + 3] + b'\0' if order == '<' else b'\0' + d[o:o + 3]))[0]
                for i, m in enumerate(masks):
                    acc[i] += ((px & m) >> shift(m)) * 255 // (m >> shift(m))
                n += 1
        return [round(a / n) for a in acc]
    except Exception as e:  # noqa: BLE001 - reported in clicks.json, judged by the test
        return f'okunamadi: {e}'


pump(500)
form_visible = bool(root.winfo_viewable())
sx, sy = x0 + 20, y0 + 20
color = screen_color(sx + size // 2, sy + size // 2)
moves = []
for fx, fy in [(0.25, 0.30), (0.75, 0.30), (0.50, 0.15), (0.25, 0.65), (0.75, 0.65)]:
    if os.path.exists(stopped):
        break
    x, y = int(fx * w), int(fy * h)
    subprocess.run(['xdotool', 'mousemove', str(x), str(y)], check=False)
    moves.append({'fx': x / w, 'fy': y / h, 'epochMs': int(time.time() * 1000)})
    pump(600)

# Keep the square up until the recording ends.
end = time.time() + 20
while not os.path.exists(stopped) and time.time() < end:
    pump(200)
root.destroy()

shape = {'x': sx, 'y': sy, 'size': size, 'fx': sx / w, 'fy': sy / h, 'fw': size / w, 'fh': size / h, 'screenColor': color, 'formVisible': form_visible}
with open(os.path.join(sig, 'clicks.json'), 'w', encoding='utf-8') as f:
    json.dump({'screen': {'width': w, 'height': h}, 'clicks': [], 'moves': moves, 'shape': shape}, f)
print(f'linux-pointer: {len(moves)} imleç konumu ({w} x {h})')

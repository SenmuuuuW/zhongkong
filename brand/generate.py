"""在工作树运行 python3 brand/generate.py。SVG 只需标准库，样张用 macOS AppKit。"""

import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
INK, PAPER = '#0b1214', '#eceee6'
# 每套独立调重，数值为主竖笔宽度。微调时以 1 个单位为步长。
A_WEIGHT, B_WEIGHT, C_WEIGHT = 15, 16.5, 13

# 定稿图形内嵌在这里，生成时无需再找临时目录。
MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="14 14 172 180"><clipPath id="o"><circle cx="100" cy="100" r="92"/></clipPath><g clip-path="url(#o)" fill="none" stroke="#dcc27c" stroke-width="6"><path d="M95 200L95 112A105 105 0 0 0 -6.34 7.06"/><path d="M22.27 176.96A65 65 0 0 0 85 112L85 112A89.5 89.5 0 0 0 -1.38 22.55"/><path d="M21.92 166.97A55 55 0 0 0 75 112L75 112A74 74 0 0 0 3.58 38.05"/><path d="M105 200L105 112A105 105 0 0 1 206.34 7.06"/><path d="M177.73 176.96A65 65 0 0 1 115 112L115 112A89.5 89.5 0 0 1 201.38 22.55"/><path d="M178.08 166.97A55 55 0 0 1 125 112L125 112A74 74 0 0 1 196.42 38.05"/></g></svg>'
SMALL = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="14 14 172 180"><clipPath id="o"><circle cx="100" cy="100" r="92"/></clipPath><g clip-path="url(#o)" fill="none" stroke="#dcc27c" stroke-width="10.5"><path d="M91 200L91 112A95 95 0 0 0 -0.68 17.06"/><path d="M24.74 161.97A50 50 0 0 0 73 112L73 112A68 68 0 0 0 7.37 44.04"/><path d="M109 200L109 112A95 95 0 0 1 200.68 17.06"/><path d="M175.26 161.97A50 50 0 0 1 127 112L127 112A68 68 0 0 1 192.63 44.04"/></g></svg>'


def number(value):
    return f'{value:.4f}'.rstrip('0').rstrip('.')


def place(d, left):
    """把横坐标写入路径，给逐字动画留出 transform。只用绝对坐标。"""
    def shift(match):
        cmd, data = match.groups()
        points = [float(n) for n in data.split()]
        if cmd != 'V':
            for i in range(0, len(points), 1 if cmd == 'H' else 2):
                points[i] += left
        return cmd + ' '.join(map(number, points))
    return re.sub(r'([MLCQHVZ])([^MLCQHVZ]*)', shift, d.strip())


def arrange(shapes, advances, last_width, top, bottom):
    left, paths = 0, []
    for shape, advance in zip(shapes, [*advances, 0], strict=True):
        paths.append(f'<path d="{place(shape, left)}"/>')
        left += advance
    return '\n'.join(paths), (0, top, left + last_width, bottom - top)


def tangent(handle_y, joint_y, ratio):
    # s 的两段曲线在腰部共用切线，改重时按两侧控制柄的水平长度比联动。
    return joint_y + (joint_y - handle_y) * ratio


def lower(v):
    # A  高度 100，y 比两个 g 早转弯，三笔在同一高度斜切。
    h = .8 * v
    x = 94 - v
    root = f"""V96 C94 131 71 149 26 151 L16 {151-h}
               C56 {149-h} {x} 125 {x} 96"""
    y = f"""M0 3 L{v} -2 C26 35 42 66 {82-v} {98-h}
            C{91-v} 63 {95-v} 30 {97-v} 3 L98 -2
            C90 102 66 147 14 151 L4 {151-h}
            C32 {149-h} 49 122 60 99 C32 77 12 42 0 3 Z"""
    bowl = f"""C71 95 59 102 44 102 C18 102 0 81 0 50
               C0 19 19 -2 46 -2 C61 -2 72 4 {x} 16"""
    eye = f"""M47 {h-2} C28 {h-2} {v} 26 {v} 50
              C{v} 74 28 {102-h} 47 {102-h}
              C66 {102-h} {x+.2} 75 {x+.2} 49
              C{x+.2} 24 66 {h-2} 47 {h-2} Z"""
    g = f"M94 -2 {root} V83 {bowl} L{x+1} 3 Z {eye}"
    d = f"M94 -46 V100 H{x+1} L{x} 83 {bowl} V-41 Z {eye}"
    r = f"""M0 3 L{v-1} -2 L{v} 24 C22 7 36 -2 58 -2
            L54 {h+1} C31 {h+1} {v} 29 {v} 57 V100 H0 Z"""
    t = 81 - v
    a = f"""M7 12 C17 3 30 -2 44 -2 C68 -2 81 12 81 36
            V100 H{t+1} L{t} 85 C58 96 46 102 31 102
            C12 102 0 91 0 74 C0 51 21 40 {t} 38 V36
            C{t} 18 58 {h-2} 42 {h-2} C31 {h-2} 22 14 14 {12+h} Z
            M{t} {38+h-1} C31 {40+h-1} {v} 58 {v} 73
            C{v} 84 22 {102-h+1} 34 {102-h+1}
            C52 {102-h+1} {t} 78 {t} 61 Z"""
    s = f"""M70 9 L63 {9+h-1} C55 13 47 {h-2} 36 {h-2}
            C25 {h-2} {v+2} 16 {v+2} 25 C{v+2} 35 24 39 41 {51-h/2}
            C64 {tangent(39, 51-h/2, 23/17)} 73 60 73 75 C73 92 58 102 37 102
            C21 102 8 97 0 88 L8 {88-h+1} C16 85 26 {102-h} 37 {102-h}
            C50 {102-h} {73-v} 85 {73-v} 76 C{73-v} 67 52 62 34 {51+h/2}
            C13 {tangent(62, 51+h/2, 21/18)} 3 43 3 26 C3 10 17 -2 37 -2 C51 -2 62 2 70 9 Z"""
    i = f"""M0 3 L{v} -2 V100 H0 Z
            M{v/2} -42 C{v-2} -42 {v+2} -38 {v+2} -32.5
            C{v+2} -27 {v-2} -23 {v/2} -23
            C2 -23 -2 -27 -2 -32.5 C-2 -38 2 -42 {v/2} -42 Z"""
    l = f"""M0 -41 L{v} -46 V62 C{v} 79 23 {100-h-1} 43 {102-h}
            L36 102 C12 100 0 87 0 64 Z"""
    return arrange([y, g, g, d, r, a, s, i, l],
                   [108, 113, 112, 119, 64, 100, 95, 41], 43, -46, 151)


def inscription(v):
    # B  双层 g 的耳、腰和下环各自收细。弧形衬线的根部沿竖笔方向相切。
    h = v * .5
    x = 62 - v / 2
    z = x + v
    y = f"""M0 -43 L{v+5} -46 C39 -25 55 3 64 31
            C73 4 88 -25 103 -46 L117 -43
            C90 -12 {z} 28 {z} 55 V74
            C{z} 89 {z+2} 93 86 95 V100 H38 V95
            C{x-2} 93 {x} 89 {x} 74 V55
            C{x} 29 27 -15 0 -43 Z"""
    g = f"""M41 -2 C49 -2 56 0 62 4 C70 -2 79 -5 90 -5
            L87 9 C80 7 74 6 67 8 C74 14 78 22 78 31
            C78 51 62 65 40 65 C36 65 32 64.5 28 63.5
            C22 67 19 71 19 75 C19 82 26 84 40 84
            H53 C77 84 88 93 88 110 C88 135 65 153 35 153
            C13 153 0 143 0 128 C0 116 8 107 21 99
            C11 96 6 90 6 82 C6 74 12 67 21 61
            C10 55 4 45 4 33 C4 13 20 -2 41 -2 Z
            M40 {h-2} C27 {h-2} {3+v} 17 {3+v} 31
            C{3+v} 47 28 {65-h} 42 {65-h}
            C55 {65-h} {79-v} 47 {79-v} 33 C{79-v} 17 54 {h-2} 40 {h-2} Z
            M30 {82+v} C20 106 {v-2} 115 {v-2} 124
            C{v-2} 137 25 {153-h} 40 {153-h}
            C59 {153-h} {88-v+2} 133 {88-v+2} 117
            C{88-v+2} 105 65 {84+v} 49 {84+v} Q37 {84+v} 30 {82+v} Z"""
    x = 86 - v
    d = f"""M86 -50 V73 C86 87 88 89 99 90 V95 L{x} 102 V89
            C62 97 52 102 40 102 C16 102 0 82 0 54
            C0 21 21 -2 50 -2 C57 -2 63 -1 {x} 2 V-20
            C{x} -33 66 -35 55 -35 V-40 Z
            M{x} 31 C{x} 16 61 {h-2} 48 {h-2}
            C29 {h-2} {v+1} 24 {v+1} 49
            C{v+1} 77 30 {100-h} 48 {100-h}
            C56 {100-h} 64 88 {x} 80 Z"""
    x = 14 + v
    r = f"""M0 7 L{x} -3 V21 C40 5 50 -2 63 -2
            C67 -2 70 -1 73 1 L69 17 C64 14 60 13 56 13
            C46 13 38 19 {x} 32 V74 C{x} 90 {x+2} 93 48 95
            V100 H0 V95 C12 93 14 90 14 74 V32 C14 17 12 13 0 12 Z"""
    x = 75 - v
    a = f"""M6 22 C14 8 29 -2 46 -2 C66 -2 75 10 75 32
            V75 C75 88 79 92 89 90 L91 95 C86 99 81 102 74 102
            C65 102 60 97 {x} 88 C49 97 39 102 27 102
            C11 102 0 91 0 76 C0 58 13 50 {x} 36 V32
            C{x} 16 52 {h} 40 {h} C30 {h} 23 15 20 29 Z
            M{x} {36+h} C26 {46+h} {v} 61 {v} 73
            C{v} 85 24 {100-h} 35 {100-h}
            C43 {100-h} 51 88 {x} 80 Z"""
    s = f"""M65 4 L66 27 H60 C56 12 49 {h-2} 36 {h-2}
            C25 {h-2} {v} 12 {v} 22 C{v} 32 24 36 40 {51-v/2}
            C60 {tangent(36, 51-v/2, 20/16)} 70 58 70 73 C70 90 55 102 33 102
            C21 102 10 99 2 95 L0 70 H6 C11 86 20 {102-h} 34 {102-h}
            C47 {102-h} {70-v+2} 88 {70-v+2} 78
            C{70-v+2} 69 47 65 31 {51+v/2}
            C12 {tangent(65, 51+v/2, 19/16)} 3 45 3 29 C3 11 18 -2 37 -2 C48 -2 58 0 65 4 Z"""

    def stem(top):
        return f"""M0 {top+10} L{14+v} {top} V75
                   C{14+v} 90 {16+v} 93 {28+v} 95 V100 H0 V95
                   C12 93 14 90 14 75 V{top+32}
                   C14 {top+19} 12 {top+16} 0 {top+15} Z"""

    i = stem(-3) + """M12 -31 C12 -38 17 -43 24 -43 C30 -43 34 -39 34 -33
                     C34 -26 29 -21 22 -21 C16 -21 12 -25 12 -31 Z"""
    l = stem(-50)
    return arrange([y, g, g, d, r, a, s, i, l],
                   [96, 104, 102, 111, 77, 101, 83, 57], 28+v, -50, 153)


def capitals(v):
    # C  基准高度 132，G 比 D 上下各出线 2，Y、R 和 L 的末笔向外展开。
    h = v * .87
    x = 65 - v/2
    y = f"""M0 5 L{v-2} -1 C37 14 57 38 65 67
            C73 38 93 14 {132-v} -1 L130 5
            C90 32 {130-x} 67 {130-x} 104 V132 H{x} V104
            C{x} 67 40 32 0 5 Z"""
    g = f"""M125 21 L115 29 C104 16 89 {h-2} 68 {h-2}
            C37 {h-2} {v+1} 33 {v+1} 66
            C{v+1} 100 37 {134-h} 69 {134-h}
            C88 {134-h} 104 117 {131-v} 105
            V{63+h} H76 V63 H131 V110
            C115 126 94 134 69 134 C29 134 0 105 0 66
            C0 27 29 -2 68 -2 C93 -2 112 6 125 21 Z"""
    d = f"""M0 0 H46 C90 0 119 26 119 66
            C119 106 90 132 46 132 H0 Z
            M{v} {h} V{132-h} H46 C82 {132-h} {118-v} 99 {118-v} 66
            C{118-v} 33 82 {h} 46 {h} Z"""
    r = f"""M0 0 H51 C82 0 101 15 101 39 C101 59 88 72 66 76
            C84 85 91 111 119 123 L111 134 C76 119 72 78 42 78
            H{v} V132 H0 Z
            M{v} {h} V{78-h} H50 C74 {78-h} {100-v} 57 {100-v} 39
            C{100-v} 21 74 {h} 50 {h} Z"""
    a = f"""M0 132 C21 95 44 39 59 0 H73
            C88 39 111 95 132 132 H{131-v}
            C111 119 105 106 99 93 H33 C27 106 21 119 {1+v} 132 Z
            M{33+h*.46} {93-h} H{99-h*.46}
            C83 57 74 37 66 {v+1} C58 37 49 57 {33+h*.46} {93-h} Z"""
    s = f"""M99 17 L90 26 C80 15 67 {h-2} 51 {h-2}
            C32 {h-2} {v+3} 19 {v+3} 33 C{v+3} 48 27 53 55 {66-h*.58}
            C89 {tangent(53, 66-h*.58, 34/28)} 103 77 103 98 C103 119 83 134 53 134
            C31 134 12 126 0 112 L9 103 C21 116 36 {134-h} 53 {134-h}
            C75 {134-h} {103-v} 113 {103-v} 99 C{103-v} 85 80 79 50 {66+h*.58}
            C18 {tangent(79, 66+h*.58, 32/30)} 3 56 3 34 C3 13 23 -2 51 -2 C71 -2 87 4 99 17 Z"""
    i = f'M0 0 H{v} V132 H0 Z'
    l = f"""M0 0 H{v} V{132-h} H52 C71 {132-h} 83 115 96 105
            L100 117 C87 127 73 132 52 132 H0 Z"""
    return arrange([y, g, g, d, r, a, s, i, l],
                   [136, 163, 165, 157, 140, 151, 141, 60], 100, -2, 134)


def svg(box, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{" ".join(map(number, box))}">\n{body}\n</svg>\n'


def contents(source):
    return source.split('>', 1)[1].rsplit('</svg>', 1)[0]


def transform(body, x, y, scale):
    return f'<g transform="translate({number(x)} {number(y)}) scale({scale:.8f})">\n{body}\n</g>'


def lettering(paths, color=PAPER):
    return f'<g fill="{color}">\n{paths}\n</g>'


def lockup(paths, box, height, gap, offset, mark=MARK):
    scale = height / box[3]
    left = 186 + gap
    top = 104 + offset - height/2 - box[1]*scale
    return (14, 14, left-14 + box[2]*scale, 180), (
        contents(mark) + '\n' + transform(lettering(paths), left, top, scale))


def render(source, width, height, file):
    from AppKit import NSImage, NSData, NSBitmapImageRep, NSBitmapImageFileTypePNG

    data = source.replace('<svg ', f'<svg width="{width}" height="{height}" ', 1).encode()
    image = NSImage.alloc().initWithData_(NSData.dataWithBytes_length_(data, len(data)))
    bitmap = NSBitmapImageRep.imageRepWithData_(image.TIFFRepresentation())
    png = bitmap.representationUsingType_properties_(NSBitmapImageFileTypePNG, {})
    (HERE / file).write_bytes(bytes(png))


def designs():
    return [
        ('a', *lower(A_WEIGHT), 158, 37, -2),
        ('b', *inscription(B_WEIGHT), 164, 31, 0),
        ('c', *capitals(C_WEIGHT), 100, 40, 0),
    ]


# 样张的索引与尺寸标注也直接画线，不读取系统字体。
INDEX = {
    'a': 'M0 16L6.5 0H7.5L14 16M2.8 10H11.2',
    'b': 'M1 0H7C14 0 14 7.6 7 7.6H1ZM1 7.6H8C15 7.6 15 16 8 16H1Z',
    'c': 'M14 2.4C9 -2.4 1 0 1 8C1 16 9 18.4 14 13.6',
}
SIZE = ('M0 2.8C.6 -1 6 -1 6 2.6C6 4.6 4.4 6 0 10H6.5'
        'M10 2.8C10.6 -1 16 -1 16 2.6C16 4.6 14.4 6 10 10H16.5'
        'M26 10V0H29C34 0 34 6 29 6H26M36 0L43 10M36 10L43 0')


def sheet():
    width, height = 1920, 1080
    parts = [f'<rect width="1920" height="1080" fill="{INK}"/>',
             f'<rect x="1380" width="540" height="1080" fill="{PAPER}"/>']
    for line in (360, 720):
        parts += [f'<path d="M56 {line}.5H1380" stroke="#273033"/>',
                  f'<path d="M1380 {line}.5H1864" stroke="#d2d6cd"/>']
    for j, (name, paths, box, height_in_lock, gap, offset) in enumerate(designs()):
        cy = 180 + 360*j
        parts.append(f'<path transform="translate(60 {cy-8})" d="{INDEX[name]}" '
                     'fill="none" stroke="#dcc27c" stroke-width="1.6"/>')
        for small, center, mark in [(False, 578, MARK), (True, 1202, SMALL)]:
            frame, group = lockup(paths, box, height_in_lock, gap, offset, mark)
            # 同页的裁切圆分别命名，避免引用串到另一组。
            ref = name + ('s' if small else '')
            group = group.replace('id="o"', f'id="{ref}"').replace('#o)', f'#{ref})')
            scale = 22 / height_in_lock if small else 910 / frame[2]
            mid = 104 + offset if small else 104
            parts.append(transform(group, center-(14+frame[2]/2)*scale, cy-mid*scale, scale))
        parts.append(f'<path transform="translate(1180.5 {cy+44})" d="{SIZE}" '
                     'fill="none" stroke="#91a09c" stroke-width="1.2"/>')
        scale = 404 / box[2]
        parts.append(transform(lettering(paths, INK), 1448, cy-(box[1]+box[3]/2)*scale, scale))
    render(svg((0, 0, width, height), '\n'.join(parts)), width, height, 'sheet.png')


if __name__ == '__main__':
    for key, outlines, bounds, *layout in designs():
        (HERE / f'{key}.svg').write_text(svg(bounds, lettering(outlines)))
        (HERE / f'{key}-lockup.svg').write_text(svg(*lockup(outlines, bounds, *layout)))
    sheet()


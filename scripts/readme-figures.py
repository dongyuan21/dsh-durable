"""Render the bilingual README figures from the checked-in crash traces (matplotlib)."""
import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import FancyBboxPatch

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs/figures"
OUT.mkdir(exist_ok=True)
INK, MUTED, LINE = "#172D39", "#516574", "#CBD6D9"
TEAL, GREEN, AMBER = "#106F75", "#156048", "#975019"
BG = "#FAFCFB"
def trace(name):
    return json.loads((ROOT / "results" / name).read_text())
def box(ax, x, y, w, h, color):
    ax.add_patch(FancyBboxPatch((x,y),w,h,boxstyle="round,pad=0,rounding_size=0.08",
                                linewidth=0, facecolor=color))
def label(ax, x, y, text, size=12, color=INK, bold=False, align="left"):
    ax.text(x, y, text, fontsize=size, va="center", ha=align,
            color=color, weight="bold" if bold else "normal", linespacing=1.35)
def sheet(height):
    fig, ax = plt.subplots(figsize=(8.2, height))
    fig.patch.set_facecolor(BG)
    fig.subplots_adjust(left=0, right=1, top=1, bottom=0)
    ax.set(xlim=(0,10), ylim=(0,height*1.4))
    ax.axis("off")
    return fig, ax
def save(fig, name, lang):
    fig.savefig(OUT / f"{name}-{lang}.png", dpi=160, facecolor=BG)
    plt.close(fig)

events = trace("A2-tool.json")["final"]
call = next(e["seq"] for e in events if e["type"]=="tool/call" and e["data"]["name"]=="change")
repair = next(e["seq"] for e in events if e["type"]=="tool/result" and e["data"].get("error"))
closed = next(e["seq"] for e in events if e["type"]=="turn/end" and e["data"]["reason"]["kind"]=="completed")
windows = [trace("A8-review-"+case+".json") for case in ["before-message","in-model","after-answer"]]
for lang in ("en", "zh"):
    zh = lang == "zh"
    if zh:
        try: family = font_manager.FontProperties(fname="/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc").get_name()
        except FileNotFoundError: family = "Noto Sans CJK SC"
    else: family = "DejaVu Sans"
    plt.rcParams["font.family"] = family
    fig, ax = sheet(3.0)
    label(ax,.36,3.82,"写工具之后，进程退出" if zh else "The process died after a tool wrote data",18,bold=True)
    items = [("写工具已派发","Tool dispatched"),("结果未知","Result unknown"),("只读核验回执","Receipt checked"),("文本续接完成","Review completed")]
    xs = [1.27,3.76,6.24,8.69]
    ax.plot([xs[0],xs[-1]],[2.36,2.36],color=LINE,lw=3, zorder=0)
    details = [f"seq {call}", f"seq {repair}", "外部系统" if zh else "external system",f"seq {closed}"]
    for i,(x,item) in enumerate(zip(xs,items)):
        color=[TEAL,AMBER,GREEN,GREEN][i]
        ax.scatter([x],[2.36],s=120,color=color,edgecolor=BG,lw=2)
        label(ax,x,2.95,item[0 if zh else 1],10.5,bold=True,align="center")
        label(ax,x,1.88,details[i],10,color=MUTED,align="center")
    box(ax,.40,.25,9.2,.9,"#E6F3ED")
    label(ax,.70,.72,"A2 实测    外部写入 1 次   ·   Turn 2 完成" if zh else "A2 trace     1 external write   ·   Turn 2 completed",13,color=GREEN,bold=True)
    save(fig,"tool-crash",lang)
    fig,ax=sheet(3.65)
    label(ax,.40,4.70,"Pi Durable 的三个设计选择" if zh else "Three design choices from Pi Durable",17,bold=True)
    label(ax,.65,4.04,"Pi Durable",12,color=TEAL,bold=True)
    label(ax,5.52,4.04,"dsh-durable",12,color=GREEN,bold=True)
    pairs=([("持久化任务阶段","从 Session 事件重建状态"),("重复提交复用 requestId","保留续接消息的 Inbox ID"),("工具显式声明重放安全","未知写入先核对外部回执")]
           if zh else [("Persistent task phases","Rebuild from DSH session events"),("Stable submission request IDs","Keep the original inbox message ID"),("Explicit tool replay policy","Check receipts for uncertain writes")])
    for i,(left,right) in enumerate(pairs):
        y=3.35-i*1.03
        box(ax,.40,y-.37,4.26,.74,"#E8F3F3");box(ax,5.25,y-.37,4.36,.74,"#E6F3ED")
        label(ax,.65,y,left,10.7); label(ax,5.5,y,right,10.3)
        ax.annotate("", xy=(5.18,y), xytext=(4.72,y),arrowprops=dict(arrowstyle="->",color=MUTED,lw=1.4))
    save(fig,"pi-durable-design",lang)
    fig,ax=sheet(3.55)
    label(ax,.38,4.62,"三次强杀，磁盘记录各不相同" if zh else "Three crash points, three different records",17,bold=True)
    headers=["故障位置","Step","用户输入","助手消息"] if zh else ["Crash point","Step","User input","Assistant"]
    coords=[.58,5.0,6.90,8.82]
    for j,(x,h) in enumerate(zip(coords,headers)):label(ax,x,3.81,h,11,color=MUTED,bold=True,align="left" if not j else "center")
    names=["提交输入前","模型已接单","回答已落盘"] if zh else ["Before input commit","Inside the model adapter","After the answer commit"]
    for i,(n,w) in enumerate(zip(names,windows)):
        y=3.09-i*.77
        ax.plot([.38,9.58],[y+.36,y+.36],color=LINE,lw=.8)
        label(ax,.58,y,n,11.2)
        for x,k in zip(coords[1:],["stepStartSeq","userMessageSeq","assistantMessageSeq"]):
            val=w["inspected"]["latestContinuation"][k]
            label(ax,x,y,"—" if val is None else f"seq {val}",11.5,color=MUTED if val is None else TEAL,bold=val is not None,align="center")
    count=sum(w["modelRequestsDuringRecovery"] for w in windows)
    label(ax,.58,.54, f"重启后恢复操作新增模型请求：{count}" if zh else f"Additional model requests on recovery: {count}",11.7,color=GREEN,bold=True)
    save(fig,"crash-windows",lang)

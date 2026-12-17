    def wmean(per, sel=None):
        """mean of per-row losses weighted by the keyframe weights (all 1 when KEYFRAMES is off); the act-next head
        stays unweighted (review item G-3: a keyframe one frame off is not a timing error)"""
        w = kw if sel is None else kw[sel]
        return (per.float() * w).sum() / w.sum().clamp(min=1e-6)
    tl = net.type_head(c)
    if net.v2:
        tl = tl.masked_fill(~b["omask"], -1e4)              # (kept rows are always possible: keep_rows)
    lt = F.cross_entropy(tl, typ, reduction="none")
    logs["type"] = wmean(lt)

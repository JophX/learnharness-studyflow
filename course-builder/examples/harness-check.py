def _frames(exc):
    """The lines of this file an exception passed through below the checker itself, innermost last,
    as (function, line number, source line)."""
    summaries = traceback.extract_tb(exc.__traceback__)
    here = summaries[0].filename if summaries else None
    return [(s.name, s.lineno, s.line) for s in summaries[1:] if s.filename == here]


def run_checks():
    print("Module 3 lab: %d checks. Ctrl+C stops one that runs too long." % len(CHECKS))
    print()
    passed, next_up = 0, None
    for num, name, fn in CHECKS:
        t = time.perf_counter()
        try:
            with np.errstate(all="ignore"):
                status, note = "PASS", fn()
        except NotImplementedError as e:
            f = _frames(e)
            where = f[-1][0] if f else name
            status, note = "TODO", "not written yet" if where == name else "waits for %s, which is not written yet" % where
        except _Fail as e:
            status, note = "FAIL", str(e)
        except KeyboardInterrupt:
            print("  %d  %-13s STOPPED (Ctrl+C)" % (num, name))
            next_up = next_up or (num, name)
            break
        except Exception as e:
            status, note = "ERROR", "%s: %s" % (type(e).__name__, e)
            for where, lineno, line in _frames(e)[-2:]:
                note += "\nline %d, in %s:   %s" % (lineno, where, line)
        secs = time.perf_counter() - t
        head = "  %d  %-13s %-5s %6.2f s" % (num, name, status, secs)
        if status == "PASS":
            passed += 1
            print(head + "   " + note)
        else:
            next_up = next_up or (num, name)
            if status == "TODO":
                print(head + "   " + note)
            else:
                print(head)
                for line in note.split("\n"):
                    print("        " + line)
        sys.stdout.flush()
    print()
    if passed == len(CHECKS):
        print("All %d pass. Now use what you built:" % passed)
        for cmd in ("logreg", "builds", "curve"):
            print("    python %s %s" % (_PROG, cmd))
        if not os.path.isdir(GAMES):
            print("builds and curve read your games folder, which is not at %s. Give it with --data." % GAMES)
    else:
        print("%d of %d pass." % (passed, len(CHECKS)) + (" Next: task %d, %s." % next_up if next_up else ""))


# ------------------------------------------------------------------ part C


def two_clouds(n=200, seed=0):
    """n points in the plane: half around (1, 0.5) with label 1, half around (-1, -0.5) with label 0, each

'use client';

import { Children, cloneElement, isValidElement } from "react";
import Animate, { AnimateProps } from "../animate";
import { useVisible } from "../hooks";
import Clip, { ClipOptions } from "../core/clip";
import { mergeRefs } from "../core/utils";

/**
 * Wrap around an element to animate it when it enters or leaves the viewport.
 * 
 * @see {@link https://lively.infinityfx.dev/docs/components/view-animation}
 */
export default function ViewAnimation({
    children,
    enter,
    exit = {},
    maxEnters = 1,
    maxExits = 0,
    threshold = .35,
    ...props
}: Omit<AnimateProps<'enter' | 'exit'>, 'children' | 'animate' | 'clips' | 'triggers' | 'stagger' | 'staggerLimit'> & {
    children: React.ReactElement;
    /**
     * The animation that plays when the element enters the viewport.
     */
    enter: ClipOptions | Clip;
    /**
     * The animation that plays when the element exits the viewport.
     */
    exit?: ClipOptions | Clip;
    /**
     * How many times to re-play the enter animation.
     * 
     * @default 1
     */
    maxEnters?: number;
    /**
     * How many times to re-play the exit animation.
     * 
     * @default 0
     */
    maxExits?: number;
    /**
     * @default .5
     */
    threshold?: number;
}) {
    const [ref, enters, exits] = useVisible(.35);

    return <Animate
        {...props}
        initial={props.initial || 'enter'}
        clips={{
            enter,
            exit
        }}
        triggers={{
            enter: [{ on: Math.min(enters, maxEnters), override: true }],
            exit: [{ on: Math.min(exits, maxExits), override: true }]
        }}>
        {Children.map(children, child => isValidElement(child) ?
            cloneElement(child, {
                // @ts-expect-error
                ref: mergeRefs(child.props.ref || null, ref)
            }) :
            child)}
    </Animate>;
}
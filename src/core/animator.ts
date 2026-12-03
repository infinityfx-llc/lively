import AnimationLink, { TransitionOptions } from "./animation-link";
import Clip, { ClipConfig, ClipInitials, ClipKey, ClipOptions } from "./clip";
import { deleteMorphTarget, getParentAnimator, registerAnimator, registerAsMorph, unregisterAnimator } from "./state";
import Track, { CacheKey, CorrectionAlignment } from "./track";
import { extractAnimationLinks, getInitialStyleFromLinks, mergeStyles } from "./utils";

export type LifeCycleTrigger = 'mount' | 'unmount';

export type AnimationTrigger = LifeCycleTrigger | boolean | number;

export type AnimationOptions = Omit<ClipConfig, 'duration' | 'easing'> & {
    cascade?: 'forward' | 'reverse';
    override?: boolean;
    commit?: boolean;
    tag?: string;
};

export type ScaleCorrection = 'none' | 'self' | 'parent' | 'both' | 'all';

export type AnimatorEvent = 'animationend' | 'transitionstart' | 'unmount' | 'dispose';

export default class Animator<T extends string> {

    id: string;
    parent: Animator<any> | null = null;
    dependents: Set<Animator<any>> = new Set();
    inherit: ('correction' | 'defaultTransitionOptions' | 'cache' | 'align')[] = [];
    clips: {
        [key in T]: Clip;
    };
    lifeCycleAnimations: {
        [key in LifeCycleTrigger]: [T, AnimationOptions][];
    };
    links: {
        [key in ClipKey]?: AnimationLink<any>;
    } = {};
    tracks: Set<Element> = new Set();
    trackList: Track[] = [];
    correction: ScaleCorrection;
    defaultTransitionOptions: TransitionOptions;
    cache: CacheKey[];
    align: CorrectionAlignment;
    stagger: number;
    staggerLimit: number;
    initialStylesCache: {
        [key: string]: ClipInitials;
    } = {};
    eventListeners: {
        [key in AnimatorEvent]?: Set<(...args: any) => void>;
    } = {};
    state: 'unmounted' | 'unmounting' | 'mounted' = 'unmounted';
    delayUnmountUntil = 0;
    isMounting = true;
    paused = false;
    timeout: any = 0;
    morphId = '';

    constructor({ id, clips, lifeCycleAnimations, correction, transition, stagger, staggerLimit, morph }: {
        id: string;
        clips: {
            [key in T]: Clip;
        };
        lifeCycleAnimations: {
            [key in LifeCycleTrigger]: [T, AnimationOptions][];
        };
        correction?: CorrectionAlignment | ScaleCorrection;
        transition?: (TransitionOptions & {
            cache?: CacheKey[];
        }) | boolean;
        stagger: number;
        staggerLimit: number;
        morph?: string;
    }) {
        const { cache, ...options } = typeof transition === 'object' ? transition : {
            cache: transition === true || morph ? undefined : []
        };

        this.id = id;
        this.clips = clips;
        this.lifeCycleAnimations = lifeCycleAnimations;
        this.correction = typeof correction === 'string' ? correction :
            (correction ? 'both' : 'self');
        this.defaultTransitionOptions = options;
        this.cache = cache || ['x', 'y', 'sx', 'sy', 'rotate', 'borderRadius'];
        this.align = typeof correction === 'object' ? correction : { x: 'left', y: 'top' };
        this.stagger = stagger;
        this.staggerLimit = staggerLimit;

        if (correction === undefined) this.inherit.push('correction');
        if (correction === undefined) this.inherit.push('align');
        if (!transition) this.inherit.push('defaultTransitionOptions');
        if (!cache) this.inherit.push('cache');
    }

    /**
     * @private
     */
    register(parentId: string, inherit: boolean | number, morph?: string) {
        clearTimeout(this.timeout);
        registerAnimator(this.id, this);
        if (morph) registerAsMorph(this.morphId = morph, this.id);

        if (parentId && inherit !== false) {
            this.parent = getParentAnimator(parentId, typeof inherit === 'boolean' ? 0 : inherit);
        }
        if (this.parent) {
            this.parent.dependents.add(this);

            // @ts-expect-error
            for (const key of this.inherit) this[key] = this.parent[key];
        }

        this.cacheTracks();
    }

    /**
     * @private
     */
    mount() {
        if (this.state === 'unmounted') this.trigger('mount');

        this.state = 'mounted';
    }

    /**
     * @private
     */
    dispose() {
        this.state = 'unmounted';
        this.cacheTracks();
        this.stop();

        this.timeout = setTimeout(() => {
            this.dispatch('dispose');
            unregisterAnimator(this.id);
            if (this.morphId) deleteMorphTarget(this.morphId, this.id);
            if (this.parent) this.parent.dependents.delete(this);
        }, 1);
    }

    on<K extends (...args: any) => void>(event: AnimatorEvent, callback: K, { once = false }: {
        once?: boolean;
    } = {}) {
        if (!(event in this.eventListeners)) this.eventListeners[event] = new Set();

        this.eventListeners[event]!.add(callback);
        (callback as any)._livelyRemoveAfterCall = once;
    }

    off<K extends (...args: any) => void>(event: AnimatorEvent, callback: K) {
        this.eventListeners[event]?.delete(callback);
    }

    dispatch(event: AnimatorEvent, ...args: any) {
        this.eventListeners[event]?.forEach(callback => {
            callback(...args);

            if ((callback as any)._livelyRemoveAfterCall) this.off(event, callback);
        });
    }

    getClip(name?: string) {
        if (!name || !(name in this.clips)) return null;

        const clip = this.clips[name as T];

        return !clip.isEmpty ? clip : null;
    }

    /**
     * @private
     */
    addLinks(animate: Clip | ClipOptions, initial: ClipInitials) {
        if (Object.keys(this.links).length) return;

        const [links, disposeLinks] = extractAnimationLinks(animate, initial, (key, link) => {
            this.forEachTrack((track, i) => {
                const clip = new Clip({
                    composite: 'override',
                    ...link.options,
                    [key]: link.get(i)
                });

                track.push(clip, { tag: 'animation-link' });
            });
        });

        this.links = links;
        this.initialStylesCache = {};

        this.on('dispose', () => {
            disposeLinks();
            this.links = {};
        }, { once: true });
    }

    /**
     * @private
     */
    addTrack(element: any, index: number) {
        if (!(element instanceof HTMLElement || element instanceof SVGElement) || this.tracks.has(element)) return;

        const track = new Track(element, this.cache, this.align),
            animations = this.lifeCycleAnimations['mount'];

        track.measure(this.correction);
        track.correct();

        this.tracks.add(element);
        this.trackList.splice(index, 0, track);

        if (this.state === 'mounted') animations.forEach(([name, options]) => {
            const clip = this.getClip(name); // todo: be able to get parent clip?
            
            if (clip) track.push(clip, options);
        });
        // ^ would also need to cascade lifeCycleAnimations?
    }

    getInitialStyles(initial: ClipInitials | T, state: 'mounted' | 'unmounted', index: number) {
        const key = `${state}:${index}`;
        if (key in this.initialStylesCache) return this.initialStylesCache[key];

        const clipInitials = typeof initial === 'string' ? this.clips[initial].getInitial() : initial;
        const linkStyles = getInitialStyleFromLinks(this.links, index);
        const mergedStyles = this.getMergedStyles(clipInitials, state);

        return this.initialStylesCache[key] = mergeStyles({
            backfaceVisibility: 'hidden',
            willChange: this.cache.length ? 'transform' : undefined
        }, mergedStyles, linkStyles);
    }

    /**
     * @private
     */
    getMergedStyles(styles: ClipInitials, state: 'mounted' | 'unmounted'): ClipInitials {
        if (state in this.initialStylesCache) return this.initialStylesCache[state];

        const clips = this.lifeCycleAnimations.mount
            .map(([name, options]) => {
                if (options.commit === false) return [];

                return [this.clips[name], (options.reverse || false) !== (state === 'mounted')] as const;
            })
            .filter(([clip]) => clip && !clip.isEmpty);

        if (clips.length) {
            const merged = {};

            for (const [clip, reversed] of clips) {
                Object.assign(merged, clip.getInitial(reversed));
            }

            styles = Object.assign(merged, styles);
        } else
            if (this.parent) {
                styles = this.parent.getMergedStyles(styles, state);
            }

        return this.initialStylesCache[state] = styles;
    }

    applyStyles(state: 'mounted' | 'unmounted') {
        this.trackList.forEach((track, i) => {
            const styles = this.getInitialStyles({}, state, i);

            for (const key in styles) {
                // @ts-expect-error
                track.element.style[key] = styles[key];
            }

            if (state === 'unmounted') track.clear();
        });
    }

    /**
     * @private
     */
    pretime(clip: Clip, options: AnimationOptions) {
        if (clip.isEmpty) return 0;

        const { duration, delay, iterations } = clip.getConfig(options);
        return (duration * iterations + delay) / 1000 + Math.max(Math.min(this.tracks.size, this.staggerLimit) - 1, 0) * this.stagger;
    }

    /**
     * Trigger a mount or unmount animation.
     */
    trigger(on: LifeCycleTrigger, options: AnimationOptions = {}) {
        let animations = this.lifeCycleAnimations[on],
            elapsed = 0;

        animations.forEach(([name, opts]) => elapsed = Math.max(this.play(name, Object.assign(opts, options)), elapsed));

        return elapsed;
    }

    /**
     * Play an animation by name.
     */
    play(animation: T | Clip, { cascade = 'forward', delay = 0, tag, ...options }: AnimationOptions = {}) {
        if (this.paused || (this.parent && !tag)) return 0;

        let clip = typeof animation === 'string' ? this.clips[animation] : animation;
        const tagClip = this.getClip(tag);
        if (tagClip) clip = tagClip;
        if (!tag && typeof animation === 'string') tag = animation;

        const duration = this.pretime(clip, options);
        const cascadeDelay = this.cascade(clip, {
            ...options,
            delay: cascade === 'reverse' ? delay : duration + delay,
            tag
        });

        return this.push(clip, {
            ...options,
            delay: cascade === 'reverse' ? cascadeDelay + delay : delay,
            tag
        });
    }

    /**
     * @private
     */
    cascade(clip: Clip, options: AnimationOptions) {
        let elapsed = 0;

        this.dependents.forEach(animator => {
            elapsed = Math.max(elapsed, animator.play(clip, options));
        });

        return elapsed;
    }

    forEachTrack(callback: (track: Track, index: number) => void) {
        let i = 0;

        while (i < this.tracks.size) {
            const track = this.trackList[i];

            if (!track.element.isConnected) {
                this.tracks.delete(track.element);
                this.trackList.splice(i, 1);
                continue;
            }

            callback(track, i++);
        }
    }

    push(clip: Clip, { override, delay = 0, tag, ...options }: AnimationOptions) {
        if (clip.isEmpty) return 0;

        let elapsed = 0;
        this.forEachTrack((track, i) => {
            if (override) track.clear();

            const added = track.push(clip, {
                ...options,
                tag,
                delay: delay + Math.min(i, this.staggerLimit - 1) * this.stagger
            }, i === this.tracks.size - 1 ? () => this.dispatch('animationend', tag) : undefined);

            elapsed = Math.max(elapsed, added);
        });

        return elapsed;
    }

    transition(from?: Animator<any>, options: TransitionOptions = this.defaultTransitionOptions) {
        if (this.paused || !this.cache.length) return;

        this.trackList.forEach((track, i) => {
            const { cache } = from && i < from.tracks.size ? from.trackList[i] : {};

            track.transition(cache, options); // todo: check if passing undefined gets overriden by default parameter
        });

        this.dispatch('transitionstart');
    }

    setPlayState(paused: boolean) {
        this.trackList.forEach(track => track.toggle(paused));
        this.paused = paused;

        this.dependents.forEach(animator => animator.setPlayState(paused));
    }

    /**
     * Immediately stop and remove an or all animations.
     * 
     * Will remove all animations when no argument is provided.
     */
    stop(animation?: T) {
        this.trackList.forEach(track => track.clear(animation, []));
    }

    cacheTracks() {
        this.trackList.forEach(track => {
            track.cache = track.snapshot();
            track.correctAfterEnded = true;
        });
    }

}
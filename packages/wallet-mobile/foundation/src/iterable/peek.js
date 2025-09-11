function peekable(iterable) {
    const [iterator, symbol] = 
    // @ts-expect-error can't use Symbol.asyncIterator to index iterable since it might be Iterable
    iterable[Symbol.asyncIterator] != null
        ? // @ts-expect-error can't use Symbol.asyncIterator to index iterable since it might be Iterable
            [iterable[Symbol.asyncIterator](), Symbol.asyncIterator]
        : // @ts-expect-error can't use Symbol.iterator to index iterable since it might be AsyncIterable
            [iterable[Symbol.iterator](), Symbol.iterator];
    const queue = [];
    // @ts-expect-error can't use symbol to index peekable
    return {
        peek: () => {
            return iterator.next();
        },
        push: (value) => {
            queue.push(value);
        },
        next: () => {
            if (queue.length > 0) {
                return {
                    done: false,
                    value: queue.shift(),
                };
            }
            return iterator.next();
        },
        [symbol]() {
            return this;
        },
    };
}
export { peekable as peek };
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoicGVlay5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbInBlZWsudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBc0JBLFNBQVMsUUFBUSxDQUFJLFFBQXdDO0lBQzNELE1BQU0sQ0FBQyxRQUFRLEVBQUUsTUFBTSxDQUFDO0lBQ3RCLCtGQUErRjtJQUMvRixRQUFRLENBQUMsTUFBTSxDQUFDLGFBQWEsQ0FBQyxJQUFJLElBQUk7UUFDcEMsQ0FBQyxDQUFDLCtGQUErRjtZQUMvRixDQUFDLFFBQVEsQ0FBQyxNQUFNLENBQUMsYUFBYSxDQUFDLEVBQUUsRUFBRSxNQUFNLENBQUMsYUFBYSxDQUFDO1FBQzFELENBQUMsQ0FBQywrRkFBK0Y7WUFDL0YsQ0FBQyxRQUFRLENBQUMsTUFBTSxDQUFDLFFBQVEsQ0FBQyxFQUFFLEVBQUUsTUFBTSxDQUFDLFFBQVEsQ0FBQyxDQUFDO0lBRXJELE1BQU0sS0FBSyxHQUFVLEVBQUUsQ0FBQztJQUV4QixzREFBc0Q7SUFDdEQsT0FBTztRQUNMLElBQUksRUFBRSxHQUFHLEVBQUU7WUFDVCxPQUFPLFFBQVEsQ0FBQyxJQUFJLEVBQUUsQ0FBQztRQUN6QixDQUFDO1FBQ0QsSUFBSSxFQUFFLENBQUMsS0FBVSxFQUFFLEVBQUU7WUFDbkIsS0FBSyxDQUFDLElBQUksQ0FBQyxLQUFLLENBQUMsQ0FBQztRQUNwQixDQUFDO1FBQ0QsSUFBSSxFQUFFLEdBQUcsRUFBRTtZQUNULElBQUksS0FBSyxDQUFDLE1BQU0sR0FBRyxDQUFDLEVBQUUsQ0FBQztnQkFDckIsT0FBTztvQkFDTCxJQUFJLEVBQUUsS0FBSztvQkFDWCxLQUFLLEVBQUUsS0FBSyxDQUFDLEtBQUssRUFBRTtpQkFDckIsQ0FBQztZQUNKLENBQUM7WUFFRCxPQUFPLFFBQVEsQ0FBQyxJQUFJLEVBQUUsQ0FBQztRQUN6QixDQUFDO1FBQ0QsQ0FBQyxNQUFNLENBQUM7WUFDTixPQUFPLElBQUksQ0FBQztRQUNkLENBQUM7S0FDRixDQUFDO0FBQ0osQ0FBQztBQUVELE9BQU8sRUFBRSxRQUFRLElBQUksSUFBSSxFQUFFLENBQUMifQ==
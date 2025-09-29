export function mapValues(obj, fn) {
    const result = {};
    for (const key in obj) {
        result[key] = fn(obj[key], key);
    }
    return result;
}
/** Returns a new object where all keys with undefined values have been removed. */
export function compact(obj) {
    const result = {};
    for (const key in obj) {
        if (obj[key] !== undefined) {
            result[key] = obj[key];
        }
    }
    return result;
}
export function pick(object, ...props) {
    const obj = {};
    for (const prop of props) {
        obj[prop] = object[prop];
    }
    return obj;
}
export function omit(object, ...props) {
    const obj = { ...object };
    for (const prop of props) {
        delete obj[prop];
    }
    return obj;
}
/** Equivalent to Object.entries but preserves types. */
export function getEntries(obj) {
    // See https://stackoverflow.com/a/76176570
    return Object.entries(obj);
}
/** Equivalent to Object.fromEntries but preserves types. */
export function fromEntries(entries) {
    // See https://stackoverflow.com/a/76176570
    return Object.fromEntries(entries);
}
/** Asserts all values in object are not undefined. */
export function assertRequired(obj) {
    for (const key in obj) {
        if (obj[key] === undefined) {
            throw new Error(`Missing property ${key}`);
        }
    }
    return obj;
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoib2JqZWN0LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vc3JjL2NvbGxlY3Rpb24vb2JqZWN0LnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiJBQVNBLE1BQU0sVUFBVSxTQUFTLENBQ3ZCLEdBQWlCLEVBQ2pCLEVBQTJCO0lBRTNCLE1BQU0sTUFBTSxHQUFpQixFQUFrQixDQUFDO0lBQ2hELEtBQUssTUFBTSxHQUFHLElBQUksR0FBRyxFQUFFLENBQUM7UUFDdEIsTUFBTSxDQUFDLEdBQUcsQ0FBQyxHQUFHLEVBQUUsQ0FBQyxHQUFHLENBQUMsR0FBRyxDQUFDLEVBQUUsR0FBRyxDQUFDLENBQUM7SUFDbEMsQ0FBQztJQUNELE9BQU8sTUFBTSxDQUFDO0FBQ2hCLENBQUM7QUFFRCxtRkFBbUY7QUFDbkYsTUFBTSxVQUFVLE9BQU8sQ0FBbUIsR0FBTTtJQUM5QyxNQUFNLE1BQU0sR0FBUSxFQUFFLENBQUM7SUFDdkIsS0FBSyxNQUFNLEdBQUcsSUFBSSxHQUFHLEVBQUUsQ0FBQztRQUN0QixJQUFJLEdBQUcsQ0FBQyxHQUFHLENBQUMsS0FBSyxTQUFTLEVBQUUsQ0FBQztZQUMzQixNQUFNLENBQUMsR0FBRyxDQUFDLEdBQUcsR0FBRyxDQUFDLEdBQUcsQ0FBQyxDQUFDO1FBQ3pCLENBQUM7SUFDSCxDQUFDO0lBQ0QsT0FBTyxNQUFNLENBQUM7QUFDaEIsQ0FBQztBQUtELE1BQU0sVUFBVSxJQUFJLENBQW1CLE1BQVMsRUFBRSxHQUFHLEtBQWU7SUFDbEUsTUFBTSxHQUFHLEdBQVEsRUFBRSxDQUFDO0lBQ3BCLEtBQUssTUFBTSxJQUFJLElBQUksS0FBSyxFQUFFLENBQUM7UUFDekIsR0FBRyxDQUFDLElBQUksQ0FBQyxHQUFJLE1BQWMsQ0FBQyxJQUFJLENBQUMsQ0FBQztJQUNwQyxDQUFDO0lBQ0QsT0FBTyxHQUFHLENBQUM7QUFDYixDQUFDO0FBS0QsTUFBTSxVQUFVLElBQUksQ0FBbUIsTUFBUyxFQUFFLEdBQUcsS0FBZTtJQUNsRSxNQUFNLEdBQUcsR0FBUSxFQUFFLEdBQUcsTUFBTSxFQUFFLENBQUM7SUFDL0IsS0FBSyxNQUFNLElBQUksSUFBSSxLQUFLLEVBQUUsQ0FBQztRQUN6QixPQUFPLEdBQUcsQ0FBQyxJQUFJLENBQUMsQ0FBQztJQUNuQixDQUFDO0lBQ0QsT0FBTyxHQUFHLENBQUM7QUFDYixDQUFDO0FBRUQsd0RBQXdEO0FBQ3hELE1BQU0sVUFBVSxVQUFVLENBQXlDLEdBQU07SUFDdkUsMkNBQTJDO0lBQzNDLE9BQU8sTUFBTSxDQUFDLE9BQU8sQ0FBQyxHQUFHLENBQTZDLENBQUM7QUFDekUsQ0FBQztBQUVELDREQUE0RDtBQUM1RCxNQUFNLFVBQVUsV0FBVyxDQUN6QixPQUFVO0lBRVYsMkNBQTJDO0lBQzNDLE9BQU8sTUFBTSxDQUFDLFdBQVcsQ0FBQyxPQUFPLENBQXVDLENBQUM7QUFDM0UsQ0FBQztBQUVELHNEQUFzRDtBQUN0RCxNQUFNLFVBQVUsY0FBYyxDQUFtQixHQUFNO0lBQ3JELEtBQUssTUFBTSxHQUFHLElBQUksR0FBRyxFQUFFLENBQUM7UUFDdEIsSUFBSSxHQUFHLENBQUMsR0FBRyxDQUFDLEtBQUssU0FBUyxFQUFFLENBQUM7WUFDM0IsTUFBTSxJQUFJLEtBQUssQ0FBQyxvQkFBb0IsR0FBRyxFQUFFLENBQUMsQ0FBQztRQUM3QyxDQUFDO0lBQ0gsQ0FBQztJQUNELE9BQU8sR0FBa0IsQ0FBQztBQUM1QixDQUFDIn0=
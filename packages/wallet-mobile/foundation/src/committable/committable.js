/**
 * A class that allows for a value to be committed or rolled back.
 */
export class Committable {
    currentValue;
    nextValue = undefined;
    constructor(initialValue) {
        this.currentValue = initialValue;
    }
    /**
     * Commits the uncommitted value.
     */
    commit() {
        if (this.nextValue === undefined) {
            return;
        }
        this.currentValue = this.nextValue;
        this.nextValue = undefined;
    }
    /**
     * Rolls back the uncommitted value.
     */
    rollback() {
        this.nextValue === undefined;
    }
    /**
     * Gets the current value.
     * @param includeUncommitted - Whether to include the uncommitted value.
     * @returns The current value if includeUncommitted is false, otherwise the uncommitted value.
     */
    get(includeUncommitted = false) {
        return includeUncommitted && this.nextValue ? this.nextValue : this.currentValue;
    }
    /**
     * Sets the next value to be committed to.
     * @param value - The new value to be set.
     */
    set(value) {
        this.nextValue = value;
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29tbWl0dGFibGUuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJjb21taXR0YWJsZS50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQTs7R0FFRztBQUNILE1BQU0sT0FBTyxXQUFXO0lBQ2QsWUFBWSxDQUFJO0lBQ2hCLFNBQVMsR0FBa0IsU0FBUyxDQUFDO0lBRTdDLFlBQVksWUFBZTtRQUN6QixJQUFJLENBQUMsWUFBWSxHQUFHLFlBQVksQ0FBQztJQUNuQyxDQUFDO0lBRUQ7O09BRUc7SUFDSSxNQUFNO1FBQ1gsSUFBSSxJQUFJLENBQUMsU0FBUyxLQUFLLFNBQVMsRUFBRSxDQUFDO1lBQ2pDLE9BQU87UUFDVCxDQUFDO1FBQ0QsSUFBSSxDQUFDLFlBQVksR0FBRyxJQUFJLENBQUMsU0FBUyxDQUFDO1FBQ25DLElBQUksQ0FBQyxTQUFTLEdBQUcsU0FBUyxDQUFDO0lBQzdCLENBQUM7SUFFRDs7T0FFRztJQUNJLFFBQVE7UUFDYixJQUFJLENBQUMsU0FBUyxLQUFLLFNBQVMsQ0FBQztJQUMvQixDQUFDO0lBRUQ7Ozs7T0FJRztJQUNJLEdBQUcsQ0FBQyxxQkFBOEIsS0FBSztRQUM1QyxPQUFPLGtCQUFrQixJQUFJLElBQUksQ0FBQyxTQUFTLENBQUMsQ0FBQyxDQUFDLElBQUksQ0FBQyxTQUFTLENBQUMsQ0FBQyxDQUFDLElBQUksQ0FBQyxZQUFZLENBQUM7SUFDbkYsQ0FBQztJQUVEOzs7T0FHRztJQUNJLEdBQUcsQ0FBQyxLQUFRO1FBQ2pCLElBQUksQ0FBQyxTQUFTLEdBQUcsS0FBSyxDQUFDO0lBQ3pCLENBQUM7Q0FDRiJ9
/**
 * Test class for testing string converter.
 */
export class ToStringClass {
    x;
    y;
    constructor(
    /** A value */ x, 
    /** Another value */ y) {
        this.x = x;
        this.y = y;
    }
    toString() {
        return [this.x, this.y].join('-');
    }
    static fromString(value) {
        const [x, y] = value.split('-');
        return new ToStringClass(x, y);
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY2xhc3NfYi5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbImNsYXNzX2IudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUE7O0dBRUc7QUFDSCxNQUFNLE9BQU8sYUFBYTtJQUVTO0lBQ007SUFGdkM7SUFDRSxjQUFjLENBQWlCLENBQVM7SUFDeEMsb0JBQW9CLENBQWlCLENBQVM7UUFEZixNQUFDLEdBQUQsQ0FBQyxDQUFRO1FBQ0gsTUFBQyxHQUFELENBQUMsQ0FBUTtJQUM3QyxDQUFDO0lBRUosUUFBUTtRQUNOLE9BQU8sQ0FBQyxJQUFJLENBQUMsQ0FBQyxFQUFFLElBQUksQ0FBQyxDQUFDLENBQUMsQ0FBQyxJQUFJLENBQUMsR0FBRyxDQUFDLENBQUM7SUFDcEMsQ0FBQztJQUVELE1BQU0sQ0FBQyxVQUFVLENBQUMsS0FBYTtRQUM3QixNQUFNLENBQUMsQ0FBQyxFQUFFLENBQUMsQ0FBQyxHQUFHLEtBQUssQ0FBQyxLQUFLLENBQUMsR0FBRyxDQUFDLENBQUM7UUFDaEMsT0FBTyxJQUFJLGFBQWEsQ0FBQyxDQUFDLEVBQUUsQ0FBQyxDQUFDLENBQUM7SUFDakMsQ0FBQztDQUNGIn0=